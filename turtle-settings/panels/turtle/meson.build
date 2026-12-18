panels_list += cappletname
panels_list += 'extensions'
panels_list += 'spotlight'
panels_list += 'windows'
panels_list += 'workspaces'

foreach panel_name : [cappletname, 'extensions', 'spotlight', 'windows', 'workspaces']
  desktop = 'gnome-@0@-panel.desktop'.format(panel_name)

  i18n.merge_file(
    type: 'desktop',
    input: desktop + '.in',
    output: desktop,
    po_dir: po_dir,
    install: true,
    install_dir: control_center_desktopdir
  )
endforeach

ui_sources = files(
  'cc-turtle-extensions-page.blp',
  'cc-turtle-panel.blp',
  'cc-turtle-spotlight-panel.blp',
  'cc-turtle-windows-panel.blp',
  'cc-turtle-workspaces-panel.blp',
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
  'cc-turtle-button-layout.c',
  'cc-turtle-choice-row.c',
  'cc-turtle-extensions-page.c',
  'cc-turtle-minimize-page.c',
  'cc-turtle-panel.c',
  'cc-turtle-pip-page.c',
  'cc-turtle-spotlight-panel.c',
  'cc-turtle-windows-panel.c',
  'cc-turtle-workspaces-panel.c',
)

sources += gnome.compile_resources(
  'cc-' + cappletname + '-resources',
  cappletname + '.gresource.xml',
  c_name: 'cc_' + cappletname,
  export: true,
  dependencies: blueprints,
)

cflags += [
  '-DDATADIR="@0@"'.format(control_center_datadir)
]

panels_libs += static_library(
  cappletname,
  sources: sources,
  include_directories: [ top_inc, common_inc ],
  dependencies: common_deps,
  c_args: cflags
)

subdir('icons')
