/* -*- mode: C; c-file-style: "gnu"; indent-tabs-mode: nil; -*- */
/* turtle-shell: clicking a background window (see shell-background-click.c). */
#pragma once

#include <glib.h>
#include <clutter/clutter.h>

#include "shell-util.h"

G_BEGIN_DECLS

typedef enum
{
  SHELL_BACKGROUND_CLICK_UNINITIALIZED,
  SHELL_BACKGROUND_CLICK_ACTIVE,
  SHELL_BACKGROUND_CLICK_DISABLED_ENV,
  SHELL_BACKGROUND_CLICK_NOT_INTERPOSED,
} ShellBackgroundClickState;

void _shell_background_click_init (void);

ShellBackgroundClickState _shell_background_click_get_state (void);

void _shell_background_click_set_handler (ShellBackgroundClickFunc handler,
                                          gpointer                 user_data,
                                          GDestroyNotify           notify);

void _shell_background_click_set_drag_handler (ShellBackgroundClickFunc handler,
                                               gpointer                 user_data,
                                               GDestroyNotify           notify);

void _shell_background_click_set_modified_handler (ShellBackgroundClickFunc handler,
                                                   gpointer                 user_data,
                                                   GDestroyNotify           notify);

ClutterEventType _shell_background_click_get_last_event_type (void);

G_END_DECLS
