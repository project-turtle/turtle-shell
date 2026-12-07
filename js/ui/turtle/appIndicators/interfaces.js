// This file is part of the AppIndicator/KStatusNotifierItem GNOME Shell extension
//
// This program is free software; you can redistribute it and/or
// modify it under the terms of the GNU General Public License
// as published by the Free Software Foundation; either version 2
// of the License, or (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License
// along with this program; if not, write to the Free Software
// Foundation, Inc., 51 Franklin Street, Fifth Floor, Boston, MA  02110-1301, USA.

import Gio from 'gi://Gio';

export let StatusNotifierItem = null;
export let StatusNotifierWatcher = null;
export let DBusMenu = null;

// turtle-shell: the interfaces are bundled in the shell's JS resources
// (js-resources.gresource.xml) instead of an extension directory.
const INTERFACES_URI = 'resource:///org/gnome/shell/ui/turtle/appIndicators/interfaces-xml';

// loads a xml file into an in-memory string
function loadInterfaceXml(filename) {
    const file = Gio.File.new_for_uri(`${INTERFACES_URI}/${filename}`);
    const [, contents] = file.load_contents(null);
    return `<node>${new TextDecoder().decode(contents)}</node>`;
}

export function initialize() {
    StatusNotifierItem = loadInterfaceXml('StatusNotifierItem.xml');
    StatusNotifierWatcher = loadInterfaceXml('StatusNotifierWatcher.xml');
    DBusMenu = loadInterfaceXml('DBusMenu.xml');
}

export function destroy() {
    StatusNotifierItem = null;
    StatusNotifierWatcher = null;
    DBusMenu = null;
}
