/* cc-turtle-extensions-page.h
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include <adwaita.h>

G_BEGIN_DECLS

#define CC_TYPE_TURTLE_EXTENSIONS_PAGE (cc_turtle_extensions_page_get_type ())
G_DECLARE_FINAL_TYPE (CcTurtleExtensionsPage, cc_turtle_extensions_page, CC, TURTLE_EXTENSIONS_PAGE, AdwNavigationPage)

CcTurtleExtensionsPage *cc_turtle_extensions_page_new (void);

G_END_DECLS
