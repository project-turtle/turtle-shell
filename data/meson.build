data_builddir = meson.current_build_dir()

desktop_files = [
  'org.gnome.Shell.Extensions.desktop',
]
service_files = []

if have_portal_helper
  desktop_files += 'org.gnome.Shell.PortalHelper.desktop'
  service_files += 'org.gnome.Shell.PortalHelper.service'
endif

foreach desktop_file : desktop_files
  i18n.merge_file(
    input: desktop_file + '.in',
    output: desktop_file,
    po_dir: po_dir,
    install: true,
    install_dir: desktopdir,
    type: 'desktop'
  )
endforeach

desktopconf = configuration_data()
desktopconf.set('libexecdir', libexecdir)

i18n.merge_file(
  input: configure_file(
    input: 'org.gnome.Shell.CalendarServer.desktop.in.in',
    output: 'org.gnome.Shell.CalendarServer.desktop.in',
    configuration: desktopconf
  ),
  output: 'org.gnome.Shell.CalendarServer.desktop',
  po_dir: po_dir,
  install: true,
  install_dir: desktopdir,
  type: 'desktop'
)

desktop_directories = [
  'X-GNOME-Shell-Utilities.directory',
  'X-GNOME-Shell-System.directory',
]
foreach desktop_directory : desktop_directories
  i18n.merge_file(
    input: f'@desktop_directory@.desktop.in',
    output: desktop_directory,
    po_dir: po_dir,
    install: true,
    install_dir: join_paths(datadir, 'desktop-directories'),
    type: 'desktop',
  )
endforeach

serviceconf = configuration_data()
serviceconf.set('libexecdir', libexecdir)
foreach service_file : service_files
  configure_file(
    input: service_file + '.in',
    output: service_file,
    configuration: serviceconf,
    install_dir: servicedir
  )
endforeach

theme_deps = []

subdir('dbus-interfaces')
subdir('icons')
subdir('theme')

data_resources = [
  {'name': 'dbus-interfaces'},
  {'name': 'icons'},
  {'name': 'osk-layouts'},
  {'name': 'theme', 'deps': theme_deps}
]

install_subdir('sounds', install_dir: pkgdatadir)

# turtle-shell: session modes (found via XDG_DATA_DIRS/gnome-shell/modes)
install_data('modes/turtle.json', install_dir: join_paths(pkgdatadir, 'modes'))

# turtle-shell: the app indicators' bus analyzer (finds StatusNotifierItems
# that never registered, js/ui/turtle/appIndicators/statusNotifierWatcher.js),
# with the modules it imports, laid out like the extension it comes from.
appindicator_dir = join_paths(meson.project_source_root(), 'js', 'ui', 'turtle', 'appIndicators')
install_data(
  join_paths(appindicator_dir, 'dbusUtils.js'),
  join_paths(appindicator_dir, 'logger.js'),
  install_dir: join_paths(pkgdatadir, 'appindicator'),
)
install_data(
  join_paths(appindicator_dir, 'tools', 'busAnalyzer.js'),
  install_dir: join_paths(pkgdatadir, 'appindicator', 'tools'),
)

# turtle-shell: GTK4 drop target for the dock (js/ui/turtle/dockDrop.js). Copied
# into the build dir too, which tests use as GNOME_SHELL_DATADIR.
configure_file(
  input: 'turtle-dock-drop-helper.js',
  output: 'turtle-dock-drop-helper.js',
  copy: true,
  install: true,
  install_dir: pkgdatadir,
)
# turtle-shell: turtle-ext, the Turtle Extensions command. In its own
# folder (session-bin, put first on PATH by turtle-shell-launch) so it never
# shadows gnome-shell or gnome-control-center. Copied into the build dir too
# (tests run it with gjs -m).
configure_file(
  input: 'turtle-ext.js',
  output: 'turtle-ext.js',
  copy: true,
)
install_data('turtle-ext.js',
  rename: 'turtle-ext',
  install_dir: join_paths(prefix, 'session-bin'),
  install_mode: 'rwxr-xr-x',
)
# turtle-shell: turtle-bugreport, collects version, settings, and journal logs.
turtle_bugreport_conf = configuration_data()
turtle_bugreport_conf.set('prefix', prefix)
configure_file(
  input: 'turtle-bugreport.py.in',
  output: 'turtle-bugreport',
  configuration: turtle_bugreport_conf,
  install: true,
  install_dir: join_paths(prefix, 'session-bin'),
  install_mode: 'rwxr-xr-x',
)
# Its turtle-ext:// link handler (copied into session-data by assemble-session-data.sh).
turtle_ext_desktop_conf = configuration_data()
turtle_ext_desktop_conf.set('session_bin', join_paths(prefix, 'session-bin'))
configure_file(
  input: 'org.gnome.Shell.Turtle.Extensions.desktop.in',
  output: 'org.gnome.Shell.Turtle.Extensions.desktop',
  configuration: turtle_ext_desktop_conf,
  install_dir: desktopdir,
)

# turtle-shell: the Tips app. The command is a small script, because the app
# finds its files next to itself. (Its launcher and icon are copied into
# session-data by assemble-session-data.sh.)
tips_dir = join_paths(pkgdatadir, 'tips')
install_subdir('tips',
  install_dir: pkgdatadir,
  exclude_files: [
    'make-pictures.py',
    'org.gnome.Shell.Turtle.Tips.svg',
    'view-pictures.js',
  ],
)
turtle_tips_conf = configuration_data()
turtle_tips_conf.set('session_bin', join_paths(prefix, 'session-bin'))
turtle_tips_conf.set('tips_dir', tips_dir)
configure_file(
  input: 'turtle-tips.in',
  output: 'turtle-tips',
  configuration: turtle_tips_conf,
  install: true,
  install_dir: join_paths(prefix, 'session-bin'),
  install_mode: 'rwxr-xr-x',
)
configure_file(
  input: 'org.gnome.Shell.Turtle.Tips.desktop.in',
  output: 'org.gnome.Shell.Turtle.Tips.desktop',
  configuration: turtle_tips_conf,
  install_dir: desktopdir,
)
install_data('tips/org.gnome.Shell.Turtle.Tips.svg',
  install_dir: join_paths(datadir, 'icons', 'hicolor', 'scalable', 'apps'),
)

# turtle-shell: session launcher, cleanup script, runtime keybinding-schema
# generator, and configured systemd/GDM session templates (all parameterized
# by the Meson prefix so RPM and /opt dev builds share one code path).
turtle_session_conf = configuration_data()
turtle_session_conf.set('prefix', prefix)
turtle_session_conf.set('bindir', bindir)
turtle_session_conf.set('datadir', datadir)
turtle_session_conf.set('libexecdir', libexecdir)

configure_file(
  input: 'turtle-session/turtle-shell-launch.in',
  output: 'turtle-shell-launch',
  configuration: turtle_session_conf,
  install: true,
  install_dir: bindir,
  install_mode: 'rwxr-xr-x',
)
configure_file(
  input: 'turtle-session/turtle-session-cleanup.in',
  output: 'turtle-session-cleanup',
  configuration: turtle_session_conf,
  install: true,
  install_dir: bindir,
  install_mode: 'rwxr-xr-x',
)
install_data(
  'turtle-session/build-turtle-keybinding-schemas.py',
  rename: 'turtle-build-keybinding-schemas',
  install_dir: libexecdir,
  install_mode: 'rwxr-xr-x',
)

turtle_session_dir = join_paths(datadir, 'turtle-session')
configure_file(
  input: 'turtle-session/turtle-shell@.service.in',
  output: 'turtle-shell@.service',
  configuration: turtle_session_conf,
  install: true,
  install_dir: join_paths(turtle_session_dir, 'systemd-user'),
)
install_data(
  'turtle-session/gnome-session-turtle.conf',
  rename: 'turtle.conf',
  install_dir: join_paths(turtle_session_dir, 'systemd-user', 'gnome-session@turtle.target.d'),
)
configure_file(
  input: 'turtle-session/turtle.desktop.in',
  output: 'turtle.desktop',
  configuration: turtle_session_conf,
  install: true,
  install_dir: turtle_session_dir,
)
install_data(
  'turtle-session/turtle.session',
  install_dir: turtle_session_dir,
)

# turtle-shell: Turtle's xdg-desktop-portal Settings backend (the shell owns
# its D-Bus name, js/ui/turtle/settingsPortal.js) and the portal config that
# puts it ahead of GNOME's. Copied into session-data by
# assemble-session-data.sh: xdg-desktop-portal finds both through the Turtle
# session's XDG_DATA_DIRS, so stock GNOME never sees them.
install_data('xdg-desktop-portal/turtle.portal',
  install_dir: join_paths(datadir, 'xdg-desktop-portal', 'portals'),
)
install_data('xdg-desktop-portal/turtle-portals.conf',
  install_dir: join_paths(datadir, 'xdg-desktop-portal'),
)

data_resources_targets = []
foreach resource : data_resources
  name = resource.get('name')
  deps = resource.get('deps', [])

  data_resources_targets += gnome.compile_resources(
    'gnome-shell-' + name,
    'gnome-shell-@0@.gresource.xml'.format(name),
    source_dir: name,
    dependencies: deps,
    gresource_bundle: true,
    install: true,
    install_dir: pkgdatadir
  )
endforeach

cursor_theme_resource = gnome.compile_resources(
  'gnome-shell-cursor-theme',
  'gnome-shell-cursor-theme.gresource.xml',
  source_dir: 'cursor-theme')

perfconf = configuration_data()
perfconf.set('datadir', datadir)
configure_file(
  input: 'perf-background.xml.in',
  output: 'perf-background.xml',
  configuration: perfconf,
  install_dir: pkgdatadir
)

keybinding_files = [
  '50-gnome-shell-launchers.xml',
  '50-gnome-shell-screenshots.xml',
  '50-gnome-shell-system.xml',
  '50-turtle-shell.xml',
]

install_data(keybinding_files, install_dir: keysdir)

turtle_keybinding_files = [
  'turtle-keybindings/00-multimedia.xml',
  'turtle-keybindings/01-input-sources.xml',
  'turtle-keybindings/01-launchers.xml',
  'turtle-keybindings/01-system.xml',
  'turtle-keybindings/50-accessibility.xml',
  'turtle-keybindings/50-gnome-shell-screenshots.xml',
  'turtle-keybindings/50-gnome-shell-system.xml',
  'turtle-keybindings/50-mutter-navigation.xml',
  'turtle-keybindings/50-mutter-system.xml',
  'turtle-keybindings/50-mutter-wayland.xml',
  'turtle-keybindings/50-mutter-windows.xml',
  'turtle-keybindings/50-turtle-shell.xml',
]

install_data(turtle_keybinding_files,
  install_dir: join_paths(pkgdatadir, 'turtle-keybindings'))


schemaconf = configuration_data()
schemaconf.set('GETTEXT_PACKAGE', meson.project_name())
schemaconf.set('DASH_APPS', run_command(
  generate_app_list, 'default-apps/dash.txt',
  check: true,
).stdout())
schemaconf.set('APP_GRID_APPS', run_command(
  generate_app_list, '--pages', 'default-apps/app-grid.txt',
  check: true,
).stdout())
schema = configure_file(
  input: 'org.gnome.shell.gschema.xml.in',
  output: 'org.gnome.shell.gschema.xml',
  configuration: schemaconf,
  install_dir: schemadir
)
install_data('00_org.gnome.shell.gschema.override', install_dir: schemadir)

if have_systemd
  unitconf = configuration_data()
  unitconf.set('bindir', bindir)
  configure_file(
    input: 'org.gnome.Shell@.service.in',
    output: 'org.gnome.Shell@.service',
    configuration: unitconf,
    install_dir: systemduserunitdir
  )

  install_data (
    'org.gnome.Shell-disable-extensions.service',
    install_dir: systemduserunitdir,
  )
endif

# turtle-shell: the fork's own settings (dock folders). Copied into the
# build dir too, so the test schema dir below includes it.
turtle_schema = configure_file(
  input: 'org.gnome.shell.turtle.gschema.xml',
  output: 'org.gnome.shell.turtle.gschema.xml',
  copy: true,
  install: true,
  install_dir: schemadir,
)

# for unit tests - gnome.compile_schemas() only looks in srcdir
compiled_schemas = custom_target('compile-schemas',
  input: [schema, turtle_schema],
  output: 'gschemas.compiled',
  command: [find_program('glib-compile-schemas'), '--strict', data_builddir],
  # turtle-shell: turtlectl runs the tests without meson test.
  build_by_default: true,
)
