/* cc-turtle-extensions-page.h
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include "shell/cc-panel.h"

G_BEGIN_DECLS

#define CC_TYPE_TURTLE_EXTENSIONS_PANEL (cc_turtle_extensions_panel_get_type ())
G_DECLARE_FINAL_TYPE (CcTurtleExtensionsPanel, cc_turtle_extensions_panel, CC, TURTLE_EXTENSIONS_PANEL, CcPanel)

G_END_DECLS
