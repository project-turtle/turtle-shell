/* -*- mode: C; c-file-style: "gnu"; indent-tabs-mode: nil; -*- */
/* turtle-shell: touchpad scroll speed (see shell-scroll-hook.c). */
#pragma once

#include <glib.h>

G_BEGIN_DECLS

typedef enum
{
  SHELL_SCROLL_HOOK_UNINITIALIZED,
  SHELL_SCROLL_HOOK_ACTIVE,
  SHELL_SCROLL_HOOK_DISABLED_ENV,
  SHELL_SCROLL_HOOK_DISABLED_NATIVE,
  SHELL_SCROLL_HOOK_DISABLED_NO_KEY,
  SHELL_SCROLL_HOOK_NOT_INTERPOSED,
} ShellScrollHookState;

void _shell_scroll_hook_init (void);

ShellScrollHookState _shell_scroll_hook_get_state (void);

double _shell_scroll_hook_get_factor (void);

G_END_DECLS
