/* -*- mode: C; c-file-style: "gnu"; indent-tabs-mode: nil; -*- */

/*
 * turtle-shell: touchpad scroll speed.
 *
 * Stock Mutter 51 ignores org.gnome.desktop.peripherals.touchpad
 * scroll-speed (upstream support is mutter!4952). Mutter reads every
 * two-finger and edge scroll delta with
 * libinput_event_pointer_get_scroll_value(), which libmutter imports through
 * its PLT. libshell is the first NEEDED library of the gnome-shell binary, so
 * the exported, unversioned definition below comes before libinput's in the
 * global lookup scope and Mutter's calls land here (an unversioned
 * definition satisfies a versioned reference). We forward to libinput and
 * scale LIBINPUT_EVENT_POINTER_SCROLL_FINGER values by the key. Wheels and
 * trackpoints (SCROLL_WHEEL, SCROLL_CONTINUOUS) are left alone.
 *
 * Two things silently break this, so never do them: giving libshell a
 * version script (a VERDEF), or loading libshell with RTLD_LOCAL.
 * _shell_scroll_hook_init() checks the binding at startup and says so in the
 * log when it doesn't hold.
 *
 * Mutter calls the hook from its input thread; the factor is an atomic
 * written from the main thread.
 *
 * Retire this once Mutter reads scroll-speed itself; until then the hook
 * turns itself off when the loaded libmutter mentions the key.
 * TURTLE_DISABLE_SCROLL_HOOK=1 turns it off by hand.
 *
 * Research: docs/turtle/research/scroll-speed/SUMMARY.md
 */

#define _GNU_SOURCE

#include "config.h"

#include <dlfcn.h>
#include <link.h>
#include <stdatomic.h>
#include <string.h>

#include <gio/gio.h>

#include "shell-scroll-hook-private.h"

#define SCROLL_SYMBOL "libinput_event_pointer_get_scroll_value"
/* The version node libmutter references (readelf --dyn-syms libmutter-51.so). */
#define SCROLL_SYMBOL_VERSION "LIBINPUT_1.19"

/* enum libinput_event_type, part of libinput's stable ABI
 * (LIBINPUT_EVENT_POINTER_MOTION = 400, ..., SCROLL_WHEEL = 404). Kept local
 * so libshell needn't build against libinput-devel. */
#define LIBINPUT_EVENT_POINTER_SCROLL_FINGER 405

#define TOUCHPAD_SCHEMA "org.gnome.desktop.peripherals.touchpad"
#define SCROLL_SPEED_KEY "scroll-speed"

/* Same clamp as mutter!4952. */
#define MIN_FACTOR 0.05
#define MAX_FACTOR 10.0

struct libinput_event;
struct libinput_event_pointer;

typedef double (* GetScrollValueFunc) (struct libinput_event_pointer *event,
                                       int                            axis);
typedef struct libinput_event * (* GetBaseEventFunc) (struct libinput_event_pointer *event);
typedef int (* GetTypeFunc) (struct libinput_event *event);

static struct {
  GetScrollValueFunc get_scroll_value;
  GetBaseEventFunc get_base_event;
  GetTypeFunc get_type;
} real;

static gsize real_resolved = 0;

/* The factor stays 1.0 (pass-through) unless init enables the hook. */
static _Atomic double scroll_factor = 1.0;
static atomic_flag logged_first_call = ATOMIC_FLAG_INIT;

static ShellScrollHookState hook_state = SHELL_SCROLL_HOOK_UNINITIALIZED;
static GSettings *touchpad_settings = NULL;

static void *
lookup_real (void       *libinput,
             const char *name,
             const char *version)
{
  void *sym = NULL;

  /* RTLD_NEXT searches the objects loaded after libshell, which include
   * libinput (a dependency of libmutter). */
  if (version)
    sym = dlvsym (RTLD_NEXT, name, version);
  if (!sym)
    sym = dlsym (RTLD_NEXT, name);
  if (!sym && libinput)
    sym = dlsym (libinput, name);

  return sym;
}

static void
resolve_real (void)
{
  void *libinput;

  if (!g_once_init_enter (&real_resolved))
    return;

  libinput = dlopen ("libinput.so.10", RTLD_NOW | RTLD_NOLOAD);

  real.get_scroll_value = lookup_real (libinput, SCROLL_SYMBOL,
                                       SCROLL_SYMBOL_VERSION);
  real.get_base_event = lookup_real (libinput,
                                     "libinput_event_pointer_get_base_event",
                                     NULL);
  real.get_type = lookup_real (libinput, "libinput_event_get_type", NULL);

  if (libinput)
    dlclose (libinput);

  /* Without the real function there is nothing sane to return. */
  if (!real.get_scroll_value)
    g_error ("turtle-scroll-hook: cannot find libinput's " SCROLL_SYMBOL);

  g_once_init_leave (&real_resolved, 1);
}

__attribute__ ((visibility ("default"), used)) double
libinput_event_pointer_get_scroll_value (struct libinput_event_pointer *event,
                                         int                            axis)
{
  double value, factor;

  resolve_real ();

  value = real.get_scroll_value (event, axis);

  factor = atomic_load_explicit (&scroll_factor, memory_order_relaxed);
  if (factor == 1.0 || !real.get_base_event || !real.get_type)
    return value;

  if (real.get_type (real.get_base_event (event)) !=
      LIBINPUT_EVENT_POINTER_SCROLL_FINGER)
    return value;

  if (!atomic_flag_test_and_set (&logged_first_call))
    g_message ("turtle-scroll-hook: scaling touchpad scrolling (first event, factor %.3g)",
               factor);

  return value * factor;
}

static double
clamp_factor (double factor)
{
  if (!(factor >= MIN_FACTOR)) /* also catches NaN */
    return factor > 0 ? MIN_FACTOR : 1.0;
  return MIN (factor, MAX_FACTOR);
}

static void
on_scroll_speed_changed (GSettings  *settings,
                         const char *key,
                         gpointer    user_data)
{
  double factor = clamp_factor (g_settings_get_double (settings, key));

  atomic_store_explicit (&scroll_factor, factor, memory_order_relaxed);
}

/* TRUE if the loaded libmutter contains the key's name, i.e. Mutter can
 * read the setting itself and scaling again here would double it. */
static gboolean
mutter_handles_scroll_speed (void)
{
  g_autoptr (GMappedFile) file = NULL;
  void *meta_sym;
  Dl_info info;
  const char *contents;

  meta_sym = dlsym (RTLD_DEFAULT, "meta_context_new");
  if (!meta_sym || !dladdr (meta_sym, &info) || !info.dli_fname)
    return FALSE;

  file = g_mapped_file_new (info.dli_fname, FALSE, NULL);
  if (!file)
    return FALSE;

  contents = g_mapped_file_get_contents (file);
  return contents && memmem (contents, g_mapped_file_get_length (file),
                             SCROLL_SPEED_KEY, strlen (SCROLL_SPEED_KEY)) != NULL;
}

/* TRUE if libmutter's versioned reference to the symbol binds to the
 * definition in this file. A global-scope lookup must find ours first
 * (catches an LD_PRELOAD'ed hook, or libshell loaded RTLD_LOCAL), and
 * libshell must have no version definitions: with a VERDEF our symbol gets a
 * version node and no longer matches libmutter's LIBINPUT_1.19 reference,
 * which an unversioned dlsym() can't see. (dlvsym() isn't a substitute: it
 * never accepts unversioned definitions, unlike the PLT.) */
static gboolean
check_interposed (char **owner)
{
  void *sym;
  Dl_info sym_info, our_info;
  struct link_map *our_map = NULL;

  sym = dlsym (RTLD_DEFAULT, SCROLL_SYMBOL);
  if (!sym || !dladdr (sym, &sym_info))
    {
      *owner = g_strdup ("(unresolved)");
      return FALSE;
    }

  *owner = g_strdup (sym_info.dli_fname);

  if (!dladdr1 ((void *) clamp_factor, &our_info, (void **) &our_map,
                RTLD_DL_LINKMAP) || !our_map)
    return FALSE;

  if (sym_info.dli_fbase != our_info.dli_fbase)
    return FALSE;

  for (const ElfW(Dyn) *dyn = our_map->l_ld; dyn->d_tag != DT_NULL; dyn++)
    {
      if (dyn->d_tag == DT_VERDEF)
        {
          g_free (*owner);
          *owner = g_strdup_printf ("%s's own version node (libshell has a "
                                    "version script)", our_info.dli_fname);
          return FALSE;
        }
    }

  return TRUE;
}

void
_shell_scroll_hook_init (void)
{
  g_autoptr (GSettingsSchema) schema = NULL;
  g_autofree char *owner = NULL;
  GSettingsSchemaSource *source;

  if (hook_state != SHELL_SCROLL_HOOK_UNINITIALIZED)
    return;

  if (g_strcmp0 (g_getenv ("TURTLE_DISABLE_SCROLL_HOOK"), "1") == 0)
    {
      hook_state = SHELL_SCROLL_HOOK_DISABLED_ENV;
      g_message ("turtle-scroll-hook: off (TURTLE_DISABLE_SCROLL_HOOK=1)");
      return;
    }

  if (mutter_handles_scroll_speed ())
    {
      hook_state = SHELL_SCROLL_HOOK_DISABLED_NATIVE;
      g_message ("turtle-scroll-hook: off, Mutter reads %s itself",
                 SCROLL_SPEED_KEY);
      return;
    }

  source = g_settings_schema_source_get_default ();
  if (source)
    schema = g_settings_schema_source_lookup (source, TOUCHPAD_SCHEMA, TRUE);
  if (!schema || !g_settings_schema_has_key (schema, SCROLL_SPEED_KEY))
    {
      hook_state = SHELL_SCROLL_HOOK_DISABLED_NO_KEY;
      g_message ("turtle-scroll-hook: off, %s has no %s key",
                 TOUCHPAD_SCHEMA, SCROLL_SPEED_KEY);
      return;
    }

  if (!check_interposed (&owner))
    {
      hook_state = SHELL_SCROLL_HOOK_NOT_INTERPOSED;
      g_warning ("turtle-scroll-hook: " SCROLL_SYMBOL " resolves to %s, not "
                 "libshell; touchpad scroll speed has no effect",
                 owner);
      return;
    }

  resolve_real ();

  touchpad_settings = g_settings_new (TOUCHPAD_SCHEMA);
  g_signal_connect (touchpad_settings, "changed::" SCROLL_SPEED_KEY,
                    G_CALLBACK (on_scroll_speed_changed), NULL);
  on_scroll_speed_changed (touchpad_settings, SCROLL_SPEED_KEY, NULL);

  hook_state = SHELL_SCROLL_HOOK_ACTIVE;
  g_message ("turtle-scroll-hook: active (factor %.3g)",
             atomic_load (&scroll_factor));
}

ShellScrollHookState
_shell_scroll_hook_get_state (void)
{
  return hook_state;
}

double
_shell_scroll_hook_get_factor (void)
{
  return atomic_load_explicit (&scroll_factor, memory_order_relaxed);
}
