/*
 * turtle-shell: end-to-end check of the touchpad scroll hook
 * (src/shell-scroll-hook.c) against real libinput and the system libmutter.
 *
 * Headless Mutter has no libinput, so the shell tests can't produce real
 * libinput scroll events. This program is linked like the gnome-shell
 * binary (libshell first, then libmutter) and:
 *
 *  1. finds libmutter's own GOT slot for libinput_event_pointer_get_scroll_value
 *     (JUMP_SLOT or GLOB_DAT relocation) and checks the dynamic linker bound
 *     it to libshell, which is exactly the call Mutter's seat code makes;
 *  2. creates a uinput touchpad and a uinput wheel mouse, reads them with a
 *     libinput path context, and scrolls two fingers / the wheel;
 *  3. for every scroll event, calls through libmutter's GOT slot and compares
 *     with libinput's own function: SCROLL_FINGER values must be scaled by
 *     scroll-speed (set through GSettings, memory backend), wheel values not.
 *
 * Needs root (uinput, /dev/input). Throwaway VMs only:
 *   tests/turtle/run-scroll-hook-uinput.sh   (inside the VM)
 */

#define _GNU_SOURCE

#include <dlfcn.h>
#include <elf.h>
#include <errno.h>
#include <fcntl.h>
#include <link.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include <gio/gio.h>
#include <libevdev/libevdev.h>
#include <libevdev/libevdev-uinput.h>
#include <libinput.h>

#define SYMBOL "libinput_event_pointer_get_scroll_value"

/* Private libshell API (exported: libshell has no version script). */
void _shell_scroll_hook_init (void);
double shell_util_get_touchpad_scroll_factor (void);
const char *shell_util_get_touchpad_scroll_hook_state (void);

_Static_assert (LIBINPUT_EVENT_POINTER_SCROLL_FINGER == 405,
                "shell-scroll-hook.c hardcodes SCROLL_FINGER = 405");

typedef double (* ScrollValueFunc) (struct libinput_event_pointer *, enum libinput_pointer_axis);

static int failures = 0;

#define CHECK(cond, ...) \
  do { \
    if (cond) { printf ("ok: "); printf (__VA_ARGS__); printf ("\n"); } \
    else { failures++; printf ("FAIL: "); printf (__VA_ARGS__); printf ("\n"); } \
  } while (0)

/* --- 1. libmutter's GOT slot ------------------------------------------- */

struct got_search {
  void **slot;
  char lib[512];
};

static uintptr_t
dyn_ptr (struct dl_phdr_info *info, ElfW(Addr) ptr)
{
  /* glibc may or may not have relocated d_ptr in memory. */
  return ptr >= info->dlpi_addr ? ptr : info->dlpi_addr + ptr;
}

static int
find_got_slot (struct dl_phdr_info *info, size_t size, void *data)
{
  struct got_search *search = data;
  const ElfW(Dyn) *dyn = NULL;
  const ElfW(Sym) *symtab = NULL;
  const char *strtab = NULL;
  const ElfW(Rela) *tables[2] = { NULL, NULL };
  size_t sizes[2] = { 0, 0 };

  if (!info->dlpi_name || !strstr (info->dlpi_name, "libmutter-"))
    return 0;

  for (int i = 0; i < info->dlpi_phnum; i++)
    if (info->dlpi_phdr[i].p_type == PT_DYNAMIC)
      dyn = (const ElfW(Dyn) *) (info->dlpi_addr + info->dlpi_phdr[i].p_vaddr);
  if (!dyn)
    return 0;

  for (; dyn->d_tag != DT_NULL; dyn++)
    {
      switch (dyn->d_tag)
        {
        case DT_SYMTAB: symtab = (const void *) dyn_ptr (info, dyn->d_un.d_ptr); break;
        case DT_STRTAB: strtab = (const void *) dyn_ptr (info, dyn->d_un.d_ptr); break;
        case DT_JMPREL: tables[0] = (const void *) dyn_ptr (info, dyn->d_un.d_ptr); break;
        case DT_PLTRELSZ: sizes[0] = dyn->d_un.d_val; break;
        case DT_RELA: tables[1] = (const void *) dyn_ptr (info, dyn->d_un.d_ptr); break;
        case DT_RELASZ: sizes[1] = dyn->d_un.d_val; break;
        default: break;
        }
    }
  if (!symtab || !strtab)
    return 0;

  for (int t = 0; t < 2; t++)
    {
      if (!tables[t])
        continue;
      for (size_t i = 0; i < sizes[t] / sizeof (ElfW(Rela)); i++)
        {
          const ElfW(Rela) *rela = &tables[t][i];
          unsigned type = ELF64_R_TYPE (rela->r_info);
          const char *name;

          if (type != R_X86_64_JUMP_SLOT && type != R_X86_64_GLOB_DAT)
            continue;
          name = strtab + symtab[ELF64_R_SYM (rela->r_info)].st_name;
          if (strcmp (name, SYMBOL) == 0)
            {
              search->slot = (void **) (info->dlpi_addr + rela->r_offset);
              snprintf (search->lib, sizeof search->lib, "%s", info->dlpi_name);
              return 1;
            }
        }
    }
  return 0;
}

/* --- 2. uinput devices ------------------------------------------------- */

static struct libevdev_uinput *
create_touchpad (void)
{
  struct libevdev *dev = libevdev_new ();
  struct libevdev_uinput *uidev = NULL;
  struct input_absinfo x = { .minimum = 0, .maximum = 1200, .resolution = 12 };
  struct input_absinfo y = { .minimum = 0, .maximum = 800, .resolution = 12 };
  struct input_absinfo slot = { .minimum = 0, .maximum = 4 };
  struct input_absinfo tid = { .minimum = 0, .maximum = 65535 };
  int keys[] = { BTN_LEFT, BTN_TOUCH, BTN_TOOL_FINGER, BTN_TOOL_DOUBLETAP,
                 BTN_TOOL_TRIPLETAP, BTN_TOOL_QUADTAP };
  int err;

  libevdev_set_name (dev, "Turtle scroll-hook test touchpad");
  libevdev_set_id_bustype (dev, BUS_I2C);
  libevdev_set_id_vendor (dev, 0x1234);
  libevdev_set_id_product (dev, 0x5678);
  libevdev_enable_property (dev, INPUT_PROP_POINTER);
  libevdev_enable_property (dev, INPUT_PROP_BUTTONPAD);
  for (size_t i = 0; i < G_N_ELEMENTS (keys); i++)
    libevdev_enable_event_code (dev, EV_KEY, keys[i], NULL);
  libevdev_enable_event_code (dev, EV_ABS, ABS_X, &x);
  libevdev_enable_event_code (dev, EV_ABS, ABS_Y, &y);
  libevdev_enable_event_code (dev, EV_ABS, ABS_MT_SLOT, &slot);
  libevdev_enable_event_code (dev, EV_ABS, ABS_MT_POSITION_X, &x);
  libevdev_enable_event_code (dev, EV_ABS, ABS_MT_POSITION_Y, &y);
  libevdev_enable_event_code (dev, EV_ABS, ABS_MT_TRACKING_ID, &tid);

  err = libevdev_uinput_create_from_device (dev, LIBEVDEV_UINPUT_OPEN_MANAGED, &uidev);
  libevdev_free (dev);
  if (err)
    {
      fprintf (stderr, "uinput touchpad: %s\n", strerror (-err));
      exit (2);
    }
  return uidev;
}

static struct libevdev_uinput *
create_mouse (void)
{
  struct libevdev *dev = libevdev_new ();
  struct libevdev_uinput *uidev = NULL;
  int err;

  libevdev_set_name (dev, "Turtle scroll-hook test mouse");
  libevdev_set_id_bustype (dev, BUS_USB);
  libevdev_enable_event_code (dev, EV_KEY, BTN_LEFT, NULL);
  libevdev_enable_event_code (dev, EV_KEY, BTN_RIGHT, NULL);
  libevdev_enable_event_code (dev, EV_REL, REL_X, NULL);
  libevdev_enable_event_code (dev, EV_REL, REL_Y, NULL);
  libevdev_enable_event_code (dev, EV_REL, REL_WHEEL, NULL);
  libevdev_enable_event_code (dev, EV_REL, REL_WHEEL_HI_RES, NULL);

  err = libevdev_uinput_create_from_device (dev, LIBEVDEV_UINPUT_OPEN_MANAGED, &uidev);
  libevdev_free (dev);
  if (err)
    {
      fprintf (stderr, "uinput mouse: %s\n", strerror (-err));
      exit (2);
    }
  return uidev;
}

static void
emit (struct libevdev_uinput *dev, int type, int code, int value)
{
  libevdev_uinput_write_event (dev, type, code, value);
}

static void
syn (struct libevdev_uinput *dev)
{
  emit (dev, EV_SYN, SYN_REPORT, 0);
  usleep (10000);
}

static void
finger (struct libevdev_uinput *dev, int slot, int id, int x, int y)
{
  emit (dev, EV_ABS, ABS_MT_SLOT, slot);
  if (id >= 0)
    emit (dev, EV_ABS, ABS_MT_TRACKING_ID, id);
  emit (dev, EV_ABS, ABS_MT_POSITION_X, x);
  emit (dev, EV_ABS, ABS_MT_POSITION_Y, y);
}

static void
two_finger_scroll (struct libevdev_uinput *tp, int steps, int dy)
{
  int y = 200;

  finger (tp, 0, 1, 500, y);
  finger (tp, 1, 2, 700, y);
  emit (tp, EV_KEY, BTN_TOUCH, 1);
  emit (tp, EV_KEY, BTN_TOOL_DOUBLETAP, 1);
  emit (tp, EV_ABS, ABS_X, 500);
  emit (tp, EV_ABS, ABS_Y, y);
  syn (tp);

  for (int i = 0; i < steps; i++)
    {
      y += dy;
      finger (tp, 0, -1, 500, y);
      finger (tp, 1, -1, 700, y);
      emit (tp, EV_ABS, ABS_X, 500);
      emit (tp, EV_ABS, ABS_Y, y);
      syn (tp);
    }

  emit (tp, EV_ABS, ABS_MT_SLOT, 0);
  emit (tp, EV_ABS, ABS_MT_TRACKING_ID, -1);
  emit (tp, EV_ABS, ABS_MT_SLOT, 1);
  emit (tp, EV_ABS, ABS_MT_TRACKING_ID, -1);
  emit (tp, EV_KEY, BTN_TOUCH, 0);
  emit (tp, EV_KEY, BTN_TOOL_DOUBLETAP, 0);
  syn (tp);
}

static void
wheel_clicks (struct libevdev_uinput *mouse, int clicks)
{
  for (int i = 0; i < clicks; i++)
    {
      emit (mouse, EV_REL, REL_WHEEL, -1);
      emit (mouse, EV_REL, REL_WHEEL_HI_RES, -120);
      syn (mouse);
    }
}

/* --- 3. libinput ------------------------------------------------------- */

static int
open_restricted (const char *path, int flags, void *user_data)
{
  int fd = open (path, flags);
  return fd < 0 ? -errno : fd;
}

static void
close_restricted (int fd, void *user_data)
{
  close (fd);
}

static const struct libinput_interface iface = { open_restricted, close_restricted };

struct sums {
  int finger_events, wheel_events, other_events;
  double finger_hooked, finger_real;
  double wheel_hooked, wheel_real;
};

static void
drain (struct libinput *li, ScrollValueFunc via_mutter, ScrollValueFunc real,
       struct sums *s)
{
  struct libinput_event *ev;

  libinput_dispatch (li);
  while ((ev = libinput_get_event (li)))
    {
      enum libinput_event_type type = libinput_event_get_type (ev);

      if (type == LIBINPUT_EVENT_POINTER_SCROLL_FINGER ||
          type == LIBINPUT_EVENT_POINTER_SCROLL_WHEEL ||
          type == LIBINPUT_EVENT_POINTER_SCROLL_CONTINUOUS)
        {
          struct libinput_event_pointer *p = libinput_event_get_pointer_event (ev);
          enum libinput_pointer_axis axis = LIBINPUT_POINTER_AXIS_SCROLL_VERTICAL;

          if (libinput_event_pointer_has_axis (p, axis))
            {
              double hooked = via_mutter (p, axis);
              double plain = real (p, axis);

              if (type == LIBINPUT_EVENT_POINTER_SCROLL_FINGER)
                {
                  s->finger_events++;
                  s->finger_hooked += hooked;
                  s->finger_real += plain;
                }
              else if (type == LIBINPUT_EVENT_POINTER_SCROLL_WHEEL)
                {
                  s->wheel_events++;
                  s->wheel_hooked += hooked;
                  s->wheel_real += plain;
                }
              else
                s->other_events++;
            }
        }
      libinput_event_destroy (ev);
    }
}

static gboolean
close_to (double a, double b)
{
  return fabs (a - b) <= 1e-9 * MAX (1.0, fabs (b));
}

int
main (void)
{
  struct got_search search = { 0 };
  ScrollValueFunc via_mutter, real;
  Dl_info slot_info;
  void *libinput_so;
  struct libevdev_uinput *tp, *mouse;
  struct libinput *li;
  GSettings *settings;
  double factors[] = { 1.0, 0.5, 2.5, 0.01 /* clamps to 0.05 */ };

  if (getuid () != 0)
    {
      fprintf (stderr, "needs root (uinput); run it in a throwaway VM\n");
      return 77;
    }

  g_setenv ("GSETTINGS_BACKEND", "memory", TRUE);

  /* 1. Mutter's binding. */
  dl_iterate_phdr (find_got_slot, &search);
  CHECK (search.slot != NULL, "libmutter has a relocation for " SYMBOL " (%s)",
         search.lib);
  if (!search.slot)
    return 1;
  via_mutter = (ScrollValueFunc) *search.slot;
  CHECK (dladdr ((void *) via_mutter, &slot_info) && slot_info.dli_fname &&
         strstr (slot_info.dli_fname, "libshell-"),
         "libmutter's GOT slot points into %s", slot_info.dli_fname);

  libinput_so = dlopen ("libinput.so.10", RTLD_NOW | RTLD_NOLOAD);
  real = libinput_so ? dlvsym (libinput_so, SYMBOL, "LIBINPUT_1.19") : NULL;
  CHECK (real != NULL && (void *) real != (void *) via_mutter,
         "libinput's own definition is separate");
  if (!real)
    return 1;

  _shell_scroll_hook_init ();
  CHECK (strcmp (shell_util_get_touchpad_scroll_hook_state (), "active") == 0,
         "hook state: %s", shell_util_get_touchpad_scroll_hook_state ());
  settings = g_settings_new ("org.gnome.desktop.peripherals.touchpad");

  /* 2. Devices. */
  tp = create_touchpad ();
  mouse = create_mouse ();
  li = libinput_path_create_context (&iface, NULL);
  if (!libinput_path_add_device (li, libevdev_uinput_get_devnode (tp)) ||
      !libinput_path_add_device (li, libevdev_uinput_get_devnode (mouse)))
    {
      fprintf (stderr, "libinput could not open the uinput devices\n");
      return 1;
    }
  usleep (100000);
  {
    struct sums ignore = { 0 };
    drain (li, via_mutter, real, &ignore);
  }

  /* 3. Scroll at each factor. */
  for (size_t i = 0; i < G_N_ELEMENTS (factors); i++)
    {
      struct sums s = { 0 };
      double expected = MAX (factors[i], 0.05);

      g_settings_set_double (settings, "scroll-speed", factors[i]);
      while (g_main_context_iteration (NULL, FALSE));
      CHECK (close_to (shell_util_get_touchpad_scroll_factor (), expected),
             "scroll-speed %.2f -> factor %.2f", factors[i],
             shell_util_get_touchpad_scroll_factor ());

      two_finger_scroll (tp, 30, 12);
      for (int t = 0; t < 30; t++)
        {
          usleep (10000);
          drain (li, via_mutter, real, &s);
        }
      wheel_clicks (mouse, 3);
      usleep (50000);
      drain (li, via_mutter, real, &s);

      printf ("factor %.2f: %d finger events (real %.2f, via Mutter %.2f), "
              "%d wheel events (real %.2f, via Mutter %.2f), %d other\n",
              expected, s.finger_events, s.finger_real, s.finger_hooked,
              s.wheel_events, s.wheel_real, s.wheel_hooked, s.other_events);

      CHECK (s.finger_events > 5 && fabs (s.finger_real) > 1,
             "factor %.2f: two-finger scroll produced SCROLL_FINGER events", expected);
      CHECK (close_to (s.finger_hooked, s.finger_real * expected),
             "factor %.2f: finger scroll scaled (%.3f = %.3f x %.2f)", expected,
             s.finger_hooked, s.finger_real, expected);
      CHECK (s.wheel_events >= 3 && close_to (s.wheel_hooked, s.wheel_real),
             "factor %.2f: wheel scroll untouched (%.3f)", expected, s.wheel_hooked);
    }

  g_settings_reset (settings, "scroll-speed");
  libinput_unref (li);
  libevdev_uinput_destroy (tp);
  libevdev_uinput_destroy (mouse);

  printf (failures ? "FAILED (%d)\n" : "PASSED\n", failures);
  return failures ? 1 : 0;
}
