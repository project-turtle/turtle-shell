/* -*- mode: C; c-file-style: "gnu"; indent-tabs-mode: nil; -*- */

/*
 * turtle-shell: clicking a background window only brings it to the front
 * (macOS style; js/ui/turtle/backgroundClick.js decides when).
 *
 * Clicks on app windows never reach the shell: Mutter's own Clutter event
 * filter (meta_display_init_events(), src/core/events.c) is the first one
 * installed and hands them to Wayland clients with CLUTTER_EVENT_STOP, and
 * Clutter runs filters in the order they were added. Mutter installs it with
 * clutter_event_add_filter(), which libmutter imports from
 * libmutter-clutter through its PLT. libshell is the first NEEDED library of
 * the gnome-shell binary, so the exported, unversioned definition below
 * comes first in the global lookup scope (the trick shell-scroll-hook.c
 * uses; never give libshell a version script or load it RTLD_LOCAL). For
 * that one call (no stage, made from libmutter) we install our own filter in
 * its place and call Mutter's from it. Every other caller gets the real
 * function.
 *
 * Our filter only acts while JS has set a handler and a primary button
 * press lands on a window with no compositor modifier (Super) held, no other
 * button down, no stage grab, and not from a pen or an emulated pointer. JS
 * says whether to hold that click back; if so we activate the window (focus,
 * raise per raise-on-click, user time: what Mutter does on a click) and keep
 * the press from Mutter, so the app never sees it. Motions stay with us
 * until the pointer moves past the drag threshold, then the press is
 * replayed into Mutter's filter and the drag goes on in the app as usual
 * (moving the window by its title bar, selecting text, dragging a file out).
 * A release with no replay is swallowed too. Everything else (scrolling,
 * hover, keys, other buttons, drops onto the window) passes straight on.
 *
 * Pause Hover Effects: JS also hands us the windows whose next click would
 * only bring them forward. Plain pointer movement (no button down, no grab,
 * no pen or touch) over one of them is kept from Mutter, so Mutter's
 * Wayland pointer stays where it was: the app gets no enter or motion and
 * shows no hover highlights or tooltips. The pointer's look stays whatever
 * it last was. Apps need to know where the pointer is to scroll the right
 * thing, so the next scroll, click or touchpad gesture first replays the
 * last held-back movement (Mutter repicks, the app gets enter + motion);
 * from then on that window gets movement until the pointer leaves it.
 *
 * TURTLE_DISABLE_BACKGROUND_CLICK_HOOK=1 leaves Mutter's filter alone.
 */

#define _GNU_SOURCE

#include "config.h"

#include <dlfcn.h>

#include <clutter/clutter.h>
#include <meta/display.h>
#include <meta/meta-window-actor.h>
#include <meta/window.h>
#include <st/st.h>

#include "shell-background-click-private.h"

typedef guint (* AddFilterFunc) (ClutterStage           *stage,
                                 ClutterEventFilterFunc  func,
                                 GDestroyNotify          notify,
                                 gpointer                user_data);

typedef enum
{
  CLICK_IDLE,
  /* A press is held back; motions are swallowed until the drag threshold. */
  CLICK_HELD,
  /* The held press was replayed: the rest of the click goes to Mutter. */
  CLICK_REPLAYED,
  /* The window went away while held: swallow the release only. */
  CLICK_DROPPED,
} ClickState;

static struct {
  ShellBackgroundClickState state;

  ClutterEventFilterFunc mutter_func;
  gpointer mutter_data;

  ShellBackgroundClickFunc handler;
  gpointer handler_data;
  GDestroyNotify handler_notify;

  /* Pause Hover Effects. */
  GHashTable *paused; /* MetaWindow * set, holding a ref */
  MetaWindow *hovered; /* weak: the window of the last movement Mutter got */
  ClutterEvent *held_hover; /* the last movement kept from Mutter */
  ClutterActor *held_hover_actor; /* weak */

  ClickState click;
  ClutterEvent *press;
  ClutterActor *press_actor; /* weak */
  ClutterInputDevice *device; /* compared only, not dereferenced */
  guint button;
  float x, y;
} hook = {
  .state = SHELL_BACKGROUND_CLICK_UNINITIALIZED,
};

static void
clear_click (void)
{
  g_clear_pointer (&hook.press, clutter_event_free);
  if (hook.press_actor)
    g_object_remove_weak_pointer (G_OBJECT (hook.press_actor),
                                  (gpointer *) &hook.press_actor);
  hook.press_actor = NULL;
  hook.device = NULL;
  hook.click = CLICK_IDLE;
}

static MetaWindow *window_for_actor (ClutterActor *actor);

static gboolean
is_hover_event (const ClutterEvent *event)
{
  switch (clutter_event_type (event))
    {
    case CLUTTER_MOTION:
    case CLUTTER_ENTER:
    case CLUTTER_LEAVE:
      return TRUE;
    default:
      return FALSE;
    }
}

/* The actor a hover event puts the pointer over. */
static ClutterActor *
hover_target (const ClutterEvent *event,
              ClutterActor       *event_actor)
{
  if (clutter_event_type (event) == CLUTTER_LEAVE)
    return clutter_event_get_related (event);
  return event_actor;
}

static void
set_hovered (MetaWindow *window)
{
  if (hook.hovered == window)
    return;
  if (hook.hovered)
    g_object_remove_weak_pointer (G_OBJECT (hook.hovered),
                                  (gpointer *) &hook.hovered);
  hook.hovered = window;
  if (window)
    g_object_add_weak_pointer (G_OBJECT (window), (gpointer *) &hook.hovered);
}

static void
clear_held_hover (void)
{
  g_clear_pointer (&hook.held_hover, clutter_event_free);
  if (hook.held_hover_actor)
    g_object_remove_weak_pointer (G_OBJECT (hook.held_hover_actor),
                                  (gpointer *) &hook.held_hover_actor);
  hook.held_hover_actor = NULL;
}

static gboolean
forward (const ClutterEvent *event,
         ClutterActor       *event_actor)
{
  if (is_hover_event (event))
    {
      ClutterActor *target = hover_target (event, event_actor);

      /* Mutter repicks on this: whatever we held back is stale now. */
      clear_held_hover ();
      set_hovered (target ? window_for_actor (target) : NULL);
    }

  return hook.mutter_func (event, event_actor, hook.mutter_data);
}

/* Give Mutter the movement we kept from it, so the app knows where the
 * pointer is (before a scroll or click lands). */
static void
release_held_hover (void)
{
  ClutterEvent *event = g_steal_pointer (&hook.held_hover);
  ClutterActor *actor = hook.held_hover_actor;

  if (!event)
    return;

  if (actor)
    forward (event, actor);
  clear_held_hover ();
  clutter_event_free (event);
}

static gboolean
is_plain_hover (const ClutterEvent *event,
                ClutterActor       *target)
{
  ClutterStage *stage;

  if (clutter_event_get_flags (event) & (CLUTTER_EVENT_FLAG_POINTER_EMULATED |
                                         CLUTTER_EVENT_FLAG_SYNTHETIC))
    return FALSE;

  if (clutter_event_get_device_tool (event) ||
      clutter_event_get_event_sequence (event))
    return FALSE;

  if (clutter_event_get_state (event) & (CLUTTER_BUTTON1_MASK | CLUTTER_BUTTON2_MASK |
                                         CLUTTER_BUTTON3_MASK | CLUTTER_BUTTON4_MASK |
                                         CLUTTER_BUTTON5_MASK))
    return FALSE;

  stage = CLUTTER_STAGE (clutter_actor_get_stage (target));
  return stage && !clutter_stage_get_grab_actor (stage);
}

/* Whether to keep a hover event from Mutter (Pause Hover Effects). */
static gboolean
maybe_hold_hover (const ClutterEvent *event,
                  ClutterActor       *event_actor)
{
  ClutterActor *target;
  MetaWindow *window;

  if (!hook.paused || g_hash_table_size (hook.paused) == 0 || !event_actor)
    return FALSE;

  target = hover_target (event, event_actor);
  if (!target || !is_plain_hover (event, target))
    return FALSE;

  window = window_for_actor (target);
  if (!window || window == hook.hovered ||
      !g_hash_table_contains (hook.paused, window))
    return FALSE;

  clear_held_hover ();
  hook.held_hover = clutter_event_copy (event);
  hook.held_hover_actor = event_actor;
  g_object_add_weak_pointer (G_OBJECT (event_actor),
                             (gpointer *) &hook.held_hover_actor);
  return TRUE;
}

/* Scrolls, clicks and gestures: anything the app acts on where the pointer
 * is. */
static gboolean
needs_pointer_position (const ClutterEvent *event)
{
  switch (clutter_event_type (event))
    {
    case CLUTTER_BUTTON_PRESS:
    case CLUTTER_BUTTON_RELEASE:
    case CLUTTER_SCROLL:
    case CLUTTER_TOUCHPAD_PINCH:
    case CLUTTER_TOUCHPAD_SWIPE:
    case CLUTTER_TOUCHPAD_HOLD:
      return TRUE;
    default:
      return FALSE;
    }
}

/* Hand the held press to Mutter after all, where it was pressed. */
static void
replay_press (void)
{
  if (!hook.press_actor)
    {
      hook.click = CLICK_DROPPED;
      return;
    }

  forward (hook.press, hook.press_actor);
  hook.click = CLICK_REPLAYED;
}

static MetaWindow *
window_for_actor (ClutterActor *actor)
{
  /* Events land on a window's surface actors. */
  for (; actor; actor = clutter_actor_get_parent (actor))
    {
      if (META_IS_WINDOW_ACTOR (actor))
        return meta_window_actor_get_meta_window (META_WINDOW_ACTOR (actor));
    }

  return NULL;
}

static gboolean
is_plain_primary_press (const ClutterEvent *event,
                        ClutterActor       *event_actor,
                        MetaWindow         *window)
{
  ClutterModifierType state, grab_mods;
  ClutterStage *stage;

  if (clutter_event_get_button (event) != CLUTTER_BUTTON_PRIMARY)
    return FALSE;

  if (clutter_event_get_flags (event) & (CLUTTER_EVENT_FLAG_POINTER_EMULATED |
                                         CLUTTER_EVENT_FLAG_SYNTHETIC))
    return FALSE;

  if (clutter_event_get_device_tool (event))
    return FALSE;

  stage = CLUTTER_STAGE (clutter_actor_get_stage (event_actor));
  if (!stage || clutter_stage_get_grab_actor (stage))
    return FALSE;

  /* The press's own button is in the state already; any other means a
   * button was down before. */
  state = clutter_event_get_state (event);
  if (state & (CLUTTER_BUTTON2_MASK | CLUTTER_BUTTON3_MASK |
               CLUTTER_BUTTON4_MASK | CLUTTER_BUTTON5_MASK))
    return FALSE;

  /* Super+drag moves the window, Super+right-click opens its menu. */
  grab_mods = meta_display_get_compositor_modifiers (meta_window_get_display (window));
  if (grab_mods && (state & grab_mods))
    return FALSE;

  return !meta_window_is_override_redirect (window);
}

static gboolean
past_drag_threshold (const ClutterEvent *event)
{
  StSettings *settings = st_settings_get ();
  float x, y, dx, dy;
  int threshold;

  threshold = MAX (st_settings_get_drag_threshold (settings), 1);
  clutter_event_get_coords (event, &x, &y);
  dx = x - hook.x;
  dy = y - hook.y;

  return dx * dx + dy * dy >= (float) (threshold * threshold);
}

static gboolean
maybe_hold_press (const ClutterEvent *event,
                  ClutterActor       *event_actor)
{
  MetaWindow *window;

  if (!hook.handler || !event_actor)
    return FALSE;

  window = window_for_actor (event_actor);
  if (!window || !is_plain_primary_press (event, event_actor, window))
    return FALSE;

  if (!hook.handler (window, hook.handler_data))
    return FALSE;

  hook.press = clutter_event_copy (event);
  hook.press_actor = event_actor;
  g_object_add_weak_pointer (G_OBJECT (event_actor),
                             (gpointer *) &hook.press_actor);
  hook.device = clutter_event_get_source_device (event);
  hook.button = clutter_event_get_button (event);
  clutter_event_get_coords (event, &hook.x, &hook.y);
  hook.click = CLICK_HELD;

  meta_window_activate (window, clutter_event_get_time (event));

  return TRUE;
}

static gboolean
background_click_filter (const ClutterEvent *event,
                         ClutterActor       *event_actor,
                         gpointer            user_data)
{
  ClutterEventType type = clutter_event_type (event);
  gboolean same_device;

  if (hook.held_hover && needs_pointer_position (event))
    release_held_hover ();

  if (hook.click == CLICK_IDLE)
    {
      if (is_hover_event (event) && maybe_hold_hover (event, event_actor))
        return CLUTTER_EVENT_STOP;

      if (type == CLUTTER_BUTTON_PRESS && maybe_hold_press (event, event_actor))
        return CLUTTER_EVENT_STOP;

      return forward (event, event_actor);
    }

  same_device = clutter_event_get_source_device (event) == hook.device;

  switch (type)
    {
    case CLUTTER_BUTTON_PRESS:
      if (!same_device)
        break;

      /* Our button again: its release got lost. Start over. */
      if (clutter_event_get_button (event) == hook.button)
        {
          clear_click ();
          return background_click_filter (event, event_actor, user_data);
        }

      /* Another button while holding: the user is doing something in
       * the app after all. */
      if (hook.click == CLICK_HELD)
        replay_press ();
      break;

    case CLUTTER_MOTION:
      if (!same_device || hook.click != CLICK_HELD)
        break;

      if (!(clutter_event_get_state (event) & CLUTTER_BUTTON1_MASK))
        {
          /* The release never came by; forget the click. */
          clear_click ();
          break;
        }

      if (!past_drag_threshold (event))
        return CLUTTER_EVENT_STOP;

      replay_press ();
      break;

    case CLUTTER_BUTTON_RELEASE:
      if (!same_device || clutter_event_get_button (event) != hook.button)
        break;

      if (hook.click == CLICK_REPLAYED)
        {
          clear_click ();
          break;
        }

      clear_click ();
      return CLUTTER_EVENT_STOP;

    default:
      break;
    }

  return forward (event, event_actor);
}

/* The object (libmutter) a code address belongs to is the one that defines
 * meta_display_get_focus_window(). */
static gboolean
is_libmutter_address (const void *address)
{
  Dl_info caller, mutter;
  void *sym;

  sym = dlsym (RTLD_DEFAULT, "meta_display_get_focus_window");
  if (!sym || !dladdr (sym, &mutter) || !dladdr (address, &caller))
    return FALSE;

  return caller.dli_fbase == mutter.dli_fbase;
}

__attribute__ ((visibility ("default"), used, noinline)) guint
clutter_event_add_filter (ClutterStage           *stage,
                          ClutterEventFilterFunc  func,
                          GDestroyNotify          notify,
                          gpointer                user_data)
{
  static AddFilterFunc real = NULL;
  const void *caller = __builtin_return_address (0);

  if (!real)
    real = (AddFilterFunc) dlsym (RTLD_NEXT, "clutter_event_add_filter");
  if (!real)
    g_error ("turtle-background-click: cannot find Clutter's clutter_event_add_filter");

  if (stage || hook.mutter_func ||
      g_strcmp0 (g_getenv ("TURTLE_DISABLE_BACKGROUND_CLICK_HOOK"), "1") == 0 ||
      !is_libmutter_address (caller))
    return real (stage, func, notify, user_data);

  hook.mutter_func = func;
  hook.mutter_data = user_data;

  return real (stage, background_click_filter, notify, user_data);
}

void
_shell_background_click_init (void)
{
  if (hook.state != SHELL_BACKGROUND_CLICK_UNINITIALIZED)
    return;

  if (g_strcmp0 (g_getenv ("TURTLE_DISABLE_BACKGROUND_CLICK_HOOK"), "1") == 0)
    {
      hook.state = SHELL_BACKGROUND_CLICK_DISABLED_ENV;
      g_message ("turtle-background-click: off (TURTLE_DISABLE_BACKGROUND_CLICK_HOOK=1)");
      return;
    }

  /* Mutter installs its filter while creating the display, before the
   * compositor starts the plugin. */
  if (!hook.mutter_func)
    {
      hook.state = SHELL_BACKGROUND_CLICK_NOT_INTERPOSED;
      g_warning ("turtle-background-click: Mutter's event filter was not "
                 "seen; clicks on background windows always go through");
      return;
    }

  hook.state = SHELL_BACKGROUND_CLICK_ACTIVE;
}

ShellBackgroundClickState
_shell_background_click_get_state (void)
{
  return hook.state;
}

void
_shell_background_click_set_handler (ShellBackgroundClickFunc handler,
                                     gpointer                 user_data,
                                     GDestroyNotify           notify)
{
  GDestroyNotify old_notify = hook.handler_notify;
  gpointer old_data = hook.handler_data;

  hook.handler = handler;
  hook.handler_data = user_data;
  hook.handler_notify = notify;

  if (old_notify)
    old_notify (old_data);
}

void
_shell_background_click_set_paused_windows (GList *windows)
{
  GHashTable *paused = NULL;

  for (GList *l = windows; l; l = l->next)
    {
      if (!paused)
        paused = g_hash_table_new_full (NULL, NULL, g_object_unref, NULL);
      g_hash_table_add (paused, g_object_ref (META_WINDOW (l->data)));
    }

  g_clear_pointer (&hook.paused, g_hash_table_unref);
  hook.paused = paused;

  /* The window we held movement back from isn't paused anymore: let it
   * know where the pointer is. */
  if (hook.held_hover)
    {
      MetaWindow *window = hook.held_hover_actor
        ? window_for_actor (hover_target (hook.held_hover, hook.held_hover_actor))
        : NULL;

      if (!window || !paused || !g_hash_table_contains (paused, window))
        release_held_hover ();
    }
}
