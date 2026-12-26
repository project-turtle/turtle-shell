mutter_tests_datadir = mutter_test_dep.get_variable('tests_datadir')
dbusrunnerconf = configuration_data()
dbusrunnerconf.set('MUTTER_TEST_PKGDATADIR', mutter_tests_datadir)
dbusrunnerconf.set('SRCDIR', meson.current_source_dir())

dbus_runner = configure_file(
  input: 'gnome-shell-dbus-runner.py.in',
  output: 'gnome-shell-dbus-runner.py',
  configuration: dbusrunnerconf,
)

gvc_typelib_path = fs.parent(libgvc.get_variable('libgvc_gir')[1].full_path())
shell_typelib_path = fs.parent(libshell_gir[1].full_path())
st_typelib_path = fs.parent(libst_gir[1].full_path())

# Shared tests dependencies.
tests_dependencies = [
  compiled_schemas,
  data_resources_targets,
  libst_gir[1],
  libshell_gir[1],
  libgvc_gir[1],
]

unit_testenv = environment()
unit_testenv.set('GNOME_SHELL_DATADIR', data_builddir)
unit_testenv.append('GI_TYPELIB_PATH', gvc_typelib_path, separator: ':')
unit_testenv.append('GI_TYPELIB_PATH', shell_typelib_path, separator: ':')
unit_testenv.append('GI_TYPELIB_PATH', st_typelib_path, separator: ':')

unit_tests = {
  'asyncMutex': {},
  'breakManager': {},
  'errorUtils': {},
  'extensionUtils': {},
  'fileUtils': {
    'env': {
      'XDG_DATA_DIRS': join_paths(meson.current_source_dir(), 'unit/fixtures/datadirs/system'),
      'XDG_DATA_HOME': join_paths(meson.current_source_dir(), 'unit/fixtures/datadirs/home'),
    },
  },
  'highlighter': {},
  'injectionManager': {},
  'insertSorted': {},
  'jsParse': {},
  'markup': {},
  'params': {},
  'signalTracker': {},
  'timeLimitsManager': {
    # The time limits tests hard-code UTC to keep the code brief, so must be
    # run in UTC
    'env': { 'TZ': 'UTC' },
  },
  'url': {},
  'versionCompare': {},
}

foreach test, extra_args : unit_tests
  local_test_env = unit_testenv
  foreach var, value : extra_args.get('env', {})
    local_test_env.set(var, value)
  endforeach

  test(test, jasmine,
    args: [
      '--module',
      '--tap',
      '--no-config',
      '--interpreter', run_test,
      'unit/@0@.js'.format(test),
    ],
    suite: 'unit',
    depends: tests_dependencies,
    env: local_test_env,
    protocol: 'tap',
    workdir: meson.current_source_dir())
endforeach

shell_tests = [
  {
    'name': 'minimal',
  },
  {
    'name': 'basic',
  },
  {
    'name': 'closeWithActiveWindows',
    'env': {
      # The shader cache used by the clients can cause writes to the test home
      # directory during its removal by gnome-shell-test-tool
      'MESA_SHADER_CACHE_DISABLE': '1',
    },
  },
  {
    'name': 'multiMonitor',
  },
  {
    'name': 'uiGroupSize',
  },
  {
    'name': 'headlessStart',
    'options': ['--hotplug'],
  },
  {
    'name': 'fittsy',
  },
  {
    'name': 'dock',
    'env': {'TURTLE_PER_MONITOR_WORKSPACES': '1'},
  },
  {
    # turtle-shell: Wayland-only here; see the file for the X11 part
    'name': 'dockDrop',
    'env': {'MESA_SHADER_CACHE_DISABLE': '1'},
    'timeout': 120,
  },
  {
    'name': 'dockFolders',
    'env': {'MESA_SHADER_CACHE_DISABLE': '1'},
    'timeout': 120,
  },
  {
    'name': 'dockAttention',
    'env': {'TURTLE_PER_MONITOR_WORKSPACES': '1'},
  },
  {
    'name': 'dockMenu',
    'env': {'TURTLE_BLUR': '1'},
  },
  {
    'name': 'dockFull',
  },
  {
    'name': 'dockPlaces',
    'env': {'MESA_SHADER_CACHE_DISABLE': '1'},
    'timeout': 120,
  },
  {
    'name': 'spotlight',
    'env': {'TURTLE_SPOTLIGHT': '1', 'TURTLE_LAUNCHERS': '1'},
  },
  {
    'name': 'launchers',
    'env': {'TURTLE_LAUNCHERS': '1'},
  },
  {
    'name': 'virtualWorkspaces',
    'env': {'TURTLE_PER_MONITOR_WORKSPACES': '1'},
  },
  {
    'name': 'overviewWorkspaces',
    'env': {'TURTLE_PER_MONITOR_WORKSPACES': '1', 'TURTLE_SPOTLIGHT': '1'},
  },
  {
    'name': 'turtlePanel',
    'env': {'TURTLE_PANEL': '1', 'TURTLE_PER_MONITOR_WORKSPACES': '1'},
  },
  {
    'name': 'turtleMenuHover',
    'env': {'TURTLE_PANEL': '1', 'TURTLE_PER_MONITOR_WORKSPACES': '1'},
  },
  {
    'name': 'turtleMenuScroll',
    'env': {'TURTLE_BLUR': '1', 'TURTLE_PANEL': '1', 'TURTLE_PER_MONITOR_WORKSPACES': '1'},
  },
  {
    'name': 'appIndicators',
    'env': {'TURTLE_APP_INDICATORS': '1', 'TURTLE_PANEL': '1'},
  },
  {
    'name': 'screenOff',
    'env': {'TURTLE_SCREEN_OFF': '1', 'TURTLE_CONTROLS': '1', 'TURTLE_PANEL': '1'},
  },
  {
    'name': 'turtleControls',
    'env': {'TURTLE_CONTROLS': '1', 'TURTLE_PANEL': '1', 'TURTLE_PER_MONITOR_WORKSPACES': '1', 'TURTLE_FAKE_TOUCHPAD': '1'},
  },
  {
    'name': 'turtleBluetooth',
    'env': {'TURTLE_CONTROLS': '1', 'TURTLE_PANEL': '1', 'TURTLE_BLUETOOTH': '1'},
  },
  {
    'name': 'bluetoothAutoConnect',
    'env': {'TURTLE_BLUETOOTH': '1'},
  },
  {
    'name': 'turtleExtensions',
    'env': {'TURTLE_CONTROLS': '1', 'TURTLE_PANEL': '1'},
  },
  {
    'name': 'windowDrop',
    'env': {'TURTLE_PANEL': '1', 'TURTLE_PER_MONITOR_WORKSPACES': '1', 'TURTLE_BACKGROUND_CLICK': '1'},
  },
  {
    'name': 'monitorLayouts',
    'env': {'TURTLE_PANEL': '1', 'TURTLE_PER_MONITOR_WORKSPACES': '1'},
  },
  {
    'name': 'turtleSettings',
    'env': {'TURTLE_PANEL': '1', 'TURTLE_PER_MONITOR_WORKSPACES': '1', 'TURTLE_SPOTLIGHT': '1'},
  },
  {
    'name': 'turtleBlur',
    'env': {'TURTLE_BLUR': '1', 'TURTLE_PANEL': '1', 'TURTLE_PER_MONITOR_WORKSPACES': '1', 'TURTLE_SPOTLIGHT': '1'},
  },
  {
    'name': 'turtleShake',
    'env': {'TURTLE_SHAKE_TO_LOCATE': '1'},
  },
  {
    'name': 'turtlePip',
    'env': {'TURTLE_PIP': '1', 'TURTLE_PER_MONITOR_WORKSPACES': '1'},
  },
  {
    'name': 'turtlePipSnap',
    'env': {'TURTLE_PIP': '1', 'TURTLE_PANEL': '1', 'TURTLE_PER_MONITOR_WORKSPACES': '1'},
  },
  {
    'name': 'turtlePipHover',
    'env': {'TURTLE_PIP': '1', 'TURTLE_PANEL': '1', 'TURTLE_PER_MONITOR_WORKSPACES': '1'},
  },
  {
    'name': 'turtleQuitApps',
    'env': {'TURTLE_QUIT_APPS': '1', 'TURTLE_BLUR': '1', 'TURTLE_PANEL': '1'},
  },
  {
    'name': 'turtleGenie',
    'env': {'TURTLE_PER_MONITOR_WORKSPACES': '1'},
  },
  {
    'name': 'touchpadSpeed',
  },
  {
    'name': 'turtleAppTint',
    'env': {'TURTLE_APP_TINT': '1'},
  },
  {
    'name': 'turtleAppTintPortal',
    'env': {'TURTLE_APP_TINT': '1', 'GSETTINGS_BACKEND': 'keyfile'},
  },
  {
    'name': 'turtleAppTintFiles',
    'env': {'TURTLE_APP_TINT': '1', 'GSETTINGS_BACKEND': 'keyfile'},
  },
  {
    'name': 'turtleBackgroundClick',
    'env': {'TURTLE_BACKGROUND_CLICK': '1', 'TURTLE_PIP': '1', 'TURTLE_PER_MONITOR_WORKSPACES': '1'},
  },
  {
    'name': 'turtleBackgroundDrag',
    'env': {'TURTLE_BACKGROUND_CLICK': '1', 'TURTLE_PER_MONITOR_WORKSPACES': '1'},
  },
  {
    'name': 'turtleFileDrag',
    'env': {'TURTLE_BACKGROUND_CLICK': '1', 'TURTLE_PANEL': '1', 'TURTLE_PER_MONITOR_WORKSPACES': '1', 'TURTLE_BLUR': '1'},
  },
  {
    'name': 'turtlePopupLayer',
    'env': {'TURTLE_PANEL': '1', 'TURTLE_PER_MONITOR_WORKSPACES': '1'},
  },
  {
    'name': 'turtleTint',
    'env': {'TURTLE_BLUR': '1', 'TURTLE_PANEL': '1', 'TURTLE_PER_MONITOR_WORKSPACES': '1', 'TURTLE_SPOTLIGHT': '1'},
  },
]

libgvc_path = fs.parent(libgvc.get_variable('libgvc').full_path())

background_file = join_paths(meson.current_source_dir(), 'data', 'background.png')

shell_testenv = environment()
shell_testenv.set('G_DEBUG', 'fatal-warnings')
shell_testenv.set('G_MESSAGES_DEBUG', 'GNOME Shell')
shell_testenv.set('GNOME_SHELL_DATADIR', data_builddir)
shell_testenv.set('GNOME_SHELL_BUILDDIR', src_builddir)
shell_testenv.set('GNOME_SHELL_SESSION_MODE', 'user')
# turtle-shell: user data/config/state under the build dir, never the
# user's own (Turtle Extensions write there).
shell_testenv.set('XDG_DATA_HOME', join_paths(meson.current_build_dir(), 'xdg-home', 'data'))
shell_testenv.set('XDG_CONFIG_HOME', join_paths(meson.current_build_dir(), 'xdg-home', 'config'))
shell_testenv.set('XDG_STATE_HOME', join_paths(meson.current_build_dir(), 'xdg-home', 'state'))
shell_testenv.set('SHELL_BACKGROUND_IMAGE', '@0@'.format(background_file))
shell_testenv.append('GI_TYPELIB_PATH', gvc_typelib_path, separator: ':')
shell_testenv.append('LD_LIBRARY_PATH', libgvc_path, separator: ':')

foreach shell_test : shell_tests
  test_name = shell_test['name']
  options = shell_test.get('options', [])

  local_test_env = shell_testenv
  foreach var, value : shell_test.get('env', {})
    local_test_env.set(var, value)
  endforeach

  test(test_name, dbus_runner,
    suite: 'shell',
    args: [
      test_tool,
      '--headless',
      options,
      '@0@/shell/@1@.js'.format(meson.current_source_dir(), test_name),
    ],
    depends: [
      gnome_shell_binary,
      gnome_shell_perf_helper,
      tests_dependencies,
    ],
    env: local_test_env,
    timeout: shell_test.get('timeout', 30),
  )
endforeach
