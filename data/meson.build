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

# turtle-shell: GTK4 drop target for the dock (js/ui/dockDrop.js). Copied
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
# Its turtle-ext:// link handler (copied into session-data by turtlectl).
turtle_ext_desktop_conf = configuration_data()
turtle_ext_desktop_conf.set('session_bin', join_paths(prefix, 'session-bin'))
configure_file(
  input: 'org.gnome.Shell.Turtle.Extensions.desktop.in',
  output: 'org.gnome.Shell.Turtle.Extensions.desktop',
  configuration: turtle_ext_desktop_conf,
  install_dir: desktopdir,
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
