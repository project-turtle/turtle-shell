# Turtle Shell side-by-side RPM for Fedora 45 (GNOME 51).
#
# Installs Turtle Shell + Turtle Settings under a private prefix
# (%%{_libdir}/turtle-shell) alongside stock Fedora gnome-shell and
# gnome-control-center, exposing a separate "Turtle Shell" GDM session.
# Stock GNOME remains untouched and selectable at login.

%global turtle_prefix %{_libdir}/turtle-shell
%global mutter_api_version 51
%global mutter_built_ver %(v=$(rpm -q --qf '%%{VERSION}' mutter-devel 2>/dev/null) && echo "$v" || echo 51.0)
%global turtle_channel nightly
%global turtle_git_sha unknown

# Keep private shared libraries out of global RPM Provides/Requires so they
# never shadow or conflict with stock Fedora gnome-shell.
%global __provides_exclude_from ^%{turtle_prefix}/.*$
%global __requires_exclude ^lib(shell|st)-%{mutter_api_version}\.so|^libgvc\.so|^libgnome-shell-menu\.so|^libshew-0\.so

Name:           turtle-shell
Version:        51.2
Release:        0.1.alpha1%{?dist}
Summary:        GNOME Shell 51 fork with built-in dock, per-monitor workspaces, and Spotlight

License:        GPL-2.0-or-later AND GPL-3.0-or-later AND LGPL-2.1-or-later AND CC0-1.0
URL:            https://github.com/project-turtle/turtle-shell
Source0:        %{name}-%{version}.tar.gz

# Only x86_64 and aarch64 tested/supported on Fedora Workstation.
ExclusiveArch:  x86_64 aarch64

# Build toolchain & packaging helpers
BuildRequires:  gcc
BuildRequires:  meson >= 1.3.0
BuildRequires:  ninja-build
BuildRequires:  gettext
BuildRequires:  python3
BuildRequires:  sassc
BuildRequires:  blueprint-compiler >= 0.19
BuildRequires:  dconf
BuildRequires:  desktop-file-utils
BuildRequires:  glib2-devel
BuildRequires:  systemd-rpm-macros
BuildRequires:  binutils

# GNOME Shell 51 build dependencies
BuildRequires:  pkgconfig(atk-bridge-2.0)
BuildRequires:  pkgconfig(cairo)
BuildRequires:  pkgconfig(gcr-4) >= 3.90.0
BuildRequires:  pkgconfig(gdk-pixbuf-2.0)
BuildRequires:  pkgconfig(gio-2.0) >= 2.86.0
BuildRequires:  pkgconfig(gio-unix-2.0) >= 2.86.0
BuildRequires:  pkgconfig(girepository-2.0) >= 2.86.0
BuildRequires:  pkgconfig(gjs-1.0) >= 1.87.1
BuildRequires:  pkgconfig(glycin-2) >= 2.0
BuildRequires:  pkgconfig(gnome-autoar-0)
BuildRequires:  pkgconfig(gnome-desktop-4) >= 40
BuildRequires:  pkgconfig(gsettings-desktop-schemas) >= 50.alpha
BuildRequires:  pkgconfig(gtk4) >= 4.23
BuildRequires:  pkgconfig(json-glib-1.0) >= 1.6
BuildRequires:  pkgconfig(libecal-2.0) >= 3.33.1
BuildRequires:  pkgconfig(libedataserver-1.2) >= 3.33.1
BuildRequires:  pkgconfig(libmutter-%{mutter_api_version}) >= 51.0
BuildRequires:  pkgconfig(libnm) >= 1.52.0
BuildRequires:  pkgconfig(libpipewire-0.3) >= 0.3.49
BuildRequires:  pkgconfig(librsvg-2.0) >= 2.46
BuildRequires:  pkgconfig(libsecret-1) >= 0.18
BuildRequires:  pkgconfig(libsystemd) >= 246
BuildRequires:  pkgconfig(libxml-2.0)
BuildRequires:  pkgconfig(mutter-clutter-%{mutter_api_version}) >= 51.0
BuildRequires:  pkgconfig(mutter-cogl-%{mutter_api_version}) >= 51.0
BuildRequires:  pkgconfig(mutter-mtk-%{mutter_api_version}) >= 51.0
BuildRequires:  pkgconfig(pango) >= 1.46.0
BuildRequires:  pkgconfig(polkit-agent-1) >= 0.100
BuildRequires:  pkgconfig(systemd) >= 246
BuildRequires:  pkgconfig(x11)
BuildRequires:  pkgconfig(xext)
BuildRequires:  pkgconfig(xfixes)
BuildRequires:  pkgconfig(ibus-1.0) >= 1.5.2
BuildRequires:  pkgconfig(libstartup-notification-1.0)
BuildRequires:  pkgconfig(gstreamer-1.0)
BuildRequires:  pkgconfig(gstreamer-base-1.0)
BuildRequires:  pkgconfig(libpulse)
BuildRequires:  pkgconfig(libpulse-mainloop-glib)
BuildRequires:  pkgconfig(gobject-introspection-1.0)
BuildRequires:  pkgconfig(alsa)

# Turtle Settings (gnome-control-center 51) additional build dependencies
BuildRequires:  pkgconfig(accountsservice) >= 26.27.3
BuildRequires:  pkgconfig(colord) >= 0.1.34
BuildRequires:  pkgconfig(colord-gtk4)
BuildRequires:  pkgconfig(cups) >= 1.4
BuildRequires:  pkgconfig(epoxy)
BuildRequires:  pkgconfig(fontconfig)
BuildRequires:  pkgconfig(gnome-bg-4)
BuildRequires:  pkgconfig(gnome-bluetooth-ui-3.0)
BuildRequires:  pkgconfig(gnome-qr-gtk-4)
BuildRequires:  pkgconfig(gnome-settings-daemon) >= 48.rc
BuildRequires:  pkgconfig(gnutls)
BuildRequires:  pkgconfig(goa-1.0)
BuildRequires:  pkgconfig(goa-backend-1.0)
BuildRequires:  pkgconfig(gsound)
BuildRequires:  pkgconfig(gudev-1.0) >= 232
BuildRequires:  pkgconfig(krb5)
BuildRequires:  pkgconfig(libadwaita-1) >= 1.10
BuildRequires:  pkgconfig(libgtop-2.0)
BuildRequires:  pkgconfig(libnma-gtk4) >= 1.10.2
BuildRequires:  pkgconfig(libwacom) >= 1.4
BuildRequires:  pkgconfig(mm-glib) >= 0.7
BuildRequires:  pkgconfig(polkit-gobject-1) >= 0.103
BuildRequires:  pkgconfig(pwquality) >= 1.2.2
BuildRequires:  pkgconfig(smbclient)
BuildRequires:  pkgconfig(tecla) >= 47.0
BuildRequires:  pkgconfig(udisks2)
BuildRequires:  pkgconfig(upower-glib) >= 1.90.6
BuildRequires:  polkit-devel
BuildRequires:  cups-devel
BuildRequires:  glibc-devel

# Runtime requirements: Turtle runs side-by-side and relies on stock GNOME
# schemas, D-Bus services (CalendarServer, PortalHelper), and polkit actions.
Requires:       gnome-shell(api) = %{mutter_api_version}
Requires:       gnome-shell-common
Requires:       gnome-control-center
Requires:       gnome-session
Requires:       mutter%{?_isa} >= 51.0
Requires:       gjs%{?_isa} >= 1.87.1
Requires:       dconf
Requires:       glib2
Requires:       python3
Requires:       tecla

%description
Turtle Shell is a GNOME Shell 51 fork that integrates a native bottom dock with
intellihide and pinned folder popups, independent per-monitor workspaces, a
single-state overview with workspace strips, a Spotlight overlay (Search, Apps,
Clipboard history), an adaptive top bar with floating workspace pills, shell
blur, dynamic wallpaper colors, customizable controls, and Turtle Settings.

It installs side-by-side under %{turtle_prefix} and registers a separate
"Turtle Shell" session in GDM without replacing stock Fedora GNOME.

%prep
%autosetup -n %{name}-%{version}

%build
%{set_build_flags}

# Call meson setup directly instead of Fedora's %%meson macro because %%meson
# overrides --libdir/--datadir/--bindir to system /usr paths, which would
# conflict with stock Fedora gnome-shell and gnome-control-center.
meson setup _build-shell . \
    --prefix=%{turtle_prefix} \
    --bindir=%{turtle_prefix}/bin \
    --sbindir=%{turtle_prefix}/sbin \
    --libexecdir=%{turtle_prefix}/libexec \
    --datadir=%{turtle_prefix}/share \
    --sysconfdir=%{turtle_prefix}/etc \
    --sharedstatedir=%{turtle_prefix}/var/lib \
    --localstatedir=%{turtle_prefix}/var \
    --libdir=%{turtle_prefix}/lib \
    --includedir=%{turtle_prefix}/include \
    --infodir=%{turtle_prefix}/share/info \
    --mandir=%{turtle_prefix}/share/man \
    --buildtype=plain \
    --wrap-mode=nodownload \
    -Dtests=false \
    -Dgtk_doc=false \
    -Dman=false \
    -Dextensions_tool=false \
    -Dcamera_monitor=true \
    -Dnetworkmanager=true \
    -Dportal_helper=true \
    -Dsystemd=true \
    -Dturtle_channel=%{turtle_channel} \
    -Dturtle_git_sha=%{turtle_git_sha}

meson compile -C _build-shell %{?_smp_mflags}

meson setup _build-settings turtle-settings \
    --prefix=%{turtle_prefix} \
    --bindir=%{turtle_prefix}/bin \
    --sbindir=%{turtle_prefix}/sbin \
    --libexecdir=%{turtle_prefix}/libexec \
    --datadir=%{turtle_prefix}/share \
    --sysconfdir=%{turtle_prefix}/etc \
    --sharedstatedir=%{turtle_prefix}/var/lib \
    --localstatedir=%{turtle_prefix}/var \
    --libdir=%{turtle_prefix}/lib \
    --includedir=%{turtle_prefix}/include \
    --infodir=%{turtle_prefix}/share/info \
    --mandir=%{turtle_prefix}/share/man \
    --buildtype=plain \
    --wrap-mode=nodownload \
    -Dtests=false \
    -Ddocumentation=false \
    -Dsnap=false \
    -Dmalcontent=false \
    -Dibus=true \
    -Dlocation-services=enabled \
    -Ddeprecated-declarations=disabled \
    -Dssh_socket_activation=false

meson compile -C _build-settings %{?_smp_mflags}

%install
DESTDIR=%{buildroot} meson install -C _build-shell --no-rebuild
DESTDIR=%{buildroot} meson install -C _build-settings --no-rebuild

# Assemble session-data/ inside the private prefix (modes, Turtle GSchema,
# dconf lock DB, shadowed Settings .desktop files, turtle-ext:// handler).
sh packaging/assemble-session-data.sh \
    --prefix %{turtle_prefix} \
    --destdir %{buildroot}

# Record package build info (without strict_evr=1; RPM SONAMEs guard ABI).
cat > %{buildroot}%{turtle_prefix}/BUILD-INFO <<EOF
id=%{version}-%{release}
version=%{version}
release=%{release}
git_sha=%{turtle_git_sha}
channel=%{turtle_channel}
mutter_api=%{mutter_api_version}
mutter_built=%{mutter_built_ver}
EOF

# Install the 4 system-wide GDM / gnome-session / systemd --user integration
# files so any user can pick "Turtle Shell" at login.
install -D -m 644 \
    %{buildroot}%{turtle_prefix}/share/turtle-session/turtle.desktop \
    %{buildroot}%{_datadir}/wayland-sessions/turtle.desktop
install -D -m 644 \
    %{buildroot}%{turtle_prefix}/share/turtle-session/turtle.session \
    %{buildroot}%{_datadir}/gnome-session/sessions/turtle.session
install -D -m 644 \
    %{buildroot}%{turtle_prefix}/share/turtle-session/systemd-user/turtle-shell@.service \
    %{buildroot}%{_userunitdir}/turtle-shell@.service
install -D -m 644 \
    %{buildroot}%{turtle_prefix}/share/turtle-session/systemd-user/gnome-session@turtle.target.d/turtle.conf \
    %{buildroot}%{_userunitdir}/gnome-session@turtle.target.d/turtle.conf

%check
# 1. Verify shell-scroll-hook.c symbol interposition survived Fedora build flags:
#    libshell must export libinput_event_pointer_get_scroll_value and have no VERDEF.
LIBSHELL=%{buildroot}%{turtle_prefix}/lib/gnome-shell/libshell-%{mutter_api_version}.so
test -f "$LIBSHELL"
nm -D --defined-only "$LIBSHELL" | grep -q ' libinput_event_pointer_get_scroll_value$'
! readelf -d "$LIBSHELL" | grep -q '(VERDEF)'

# 2. Verify launcher scripts and keybinding generator syntax (without writing __pycache__).
sh -n %{buildroot}%{turtle_prefix}/bin/turtle-shell-launch
sh -n %{buildroot}%{turtle_prefix}/bin/turtle-session-cleanup
python3 -B -c "import ast; ast.parse(open('%{buildroot}%{turtle_prefix}/libexec/turtle-build-keybinding-schemas').read())"
python3 -B -c "import ast; ast.parse(open('%{buildroot}%{turtle_prefix}/session-bin/turtle-bugreport').read())"

# 3. Verify assembled session-data and zero stray /opt/turtle-shell references.
test -f %{buildroot}%{turtle_prefix}/session-data/glib-2.0/schemas/gschemas.compiled
test -f %{buildroot}%{turtle_prefix}/session-data/dconf/turtle.db
test -f %{buildroot}%{turtle_prefix}/session-data/applications/org.gnome.Settings.desktop
test -f %{buildroot}%{turtle_prefix}/session-data/applications/mimeinfo.cache
! grep -q '/opt/turtle-shell' \
    %{buildroot}%{turtle_prefix}/bin/turtle-shell-launch \
    %{buildroot}%{turtle_prefix}/bin/turtle-session-cleanup \
    %{buildroot}%{turtle_prefix}/session-data/dconf/profile \
    %{buildroot}%{turtle_prefix}/session-data/applications/org.gnome.Settings.desktop \
    %{buildroot}%{_datadir}/wayland-sessions/turtle.desktop \
    %{buildroot}%{_userunitdir}/turtle-shell@.service

%files
%license COPYING
%doc README.md
%{turtle_prefix}/
%{_datadir}/wayland-sessions/turtle.desktop
%{_datadir}/gnome-session/sessions/turtle.session
%{_userunitdir}/turtle-shell@.service
%dir %{_userunitdir}/gnome-session@turtle.target.d
%{_userunitdir}/gnome-session@turtle.target.d/turtle.conf

%changelog
* Sat Dec 12 2026 Project Turtle <dev@project-turtle.org> - 51.2-0.1.alpha1
- Rebase on GNOME Shell 51.2

* Thu Dec 10 2026 Project Turtle <dev@project-turtle.org> - 51.1-0.1.alpha1
- Initial Fedora 45 COPR package (side-by-side under %{_libdir}/turtle-shell)
