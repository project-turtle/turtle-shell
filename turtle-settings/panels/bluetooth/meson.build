panels_list += cappletname
desktop = 'gnome-@0@-panel.desktop'.format(cappletname)

i18n.merge_file(
  type: 'desktop',
  input: desktop + '.in',
  output: desktop,
  po_dir: po_dir,
  install: true,
  install_dir: control_center_desktopdir
)

ui_sources = files(
  'cc-bluetooth-pair-dialog.blp',
  'cc-bluetooth-panel.blp',
)

ui_compiled = []
foreach ui_source : ui_sources
  ui_compiled += fs.name(fs.replace_suffix(ui_source, '.ui'))
endforeach

blueprints = custom_target(
  input: ui_sources,
  output: ui_compiled,
  command: [blueprint_compiler, 'batch-compile', '@OUTDIR@', '@CURRENT_SOURCE_DIR@', '@INPUT@']
)

sources = files(
  'cc-bluetooth-device-page.c',
  'cc-bluetooth-device-row.c',
  'cc-bluetooth-obex.c',
  'cc-bluetooth-pair-dialog.c',
  'cc-bluetooth-pairing.c',
  'cc-bluetooth-panel.c',
  'cc-bluetooth-pin.c',
  'cc-bluetooth-ring.c',
  'cc-bluetooth-sound.c',
  'cc-bluetooth-store.c',
  'cc-budslink.c',
)

sources += gnome.compile_resources(
  'cc-' + cappletname + '-resources',
  cappletname + '.gresource.xml',
  # turtle-shell: Turtle Shell's own device icons
  source_dir: ['.', '../../../data/icons/scalable/status'],
  c_name: 'cc_' + cappletname,
  export: true,
  dependencies: blueprints,
)

deps = common_deps + [
  dependency('gsound'),
  gnome_bluetooth_dep,
  json_glib_dep,
  libgvc_dep,
  liblanguage_dep,
  m_dep,
]

bluetooth_panel_lib = static_library(
  cappletname,
  sources: sources,
  include_directories: [top_inc, common_inc],
  dependencies: deps,
  c_args: cflags
)
panels_libs += bluetooth_panel_lib

subdir('icons')
