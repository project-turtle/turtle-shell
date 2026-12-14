# Setting up the test VMs

Turtle Shell is built and tested in throwaway Fedora VMs, never on your own desktop session (a broken shell there takes your session down with it). `./turtle` copies one **base image** into a small pool of VMs (`vm1..vmN`) and runs everything there.

This takes about 30 minutes, mostly downloads. It is a one-time setup.

> These steps are reconstructed from the base image the project uses today (Fedora 45, gnome-shell/mutter 51.1). They haven't yet been re-run from scratch end to end; if a step fails for you, please open an issue.

## 1. Host requirements

- Linux with KVM (`/dev/kvm` readable by your user) and a systemd user session (VMs run as `systemd-run --user` units).
- `qemu-system-x86_64`, `qemu-img`, `cloud-localds` (Fedora: `qemu-kvm qemu-img cloud-utils`), `rsync`, `git`, `ssh`, Python 3.9+.
- About 10 GB of disk for the base image, plus a few GB per VM. On Btrfs or XFS the VM copies are instant reflinks; elsewhere they are full copies.
- 4 GB of RAM and 4 vCPUs per VM is comfortable; `./turtle vm scale auto --dry-run` suggests a pool size for your machine.

## 2. Make the base image

The base image lives in `~/vms/turtle` by default (`vm_template` in `.turtle.local.json` to change it).

```sh
mkdir -p ~/vms/turtle && cd ~/vms/turtle

# Fedora Cloud Base "Generic" qcow2 for the Fedora release whose gnome-shell
# matches this branch (see meson.build's version), from
# https://fedoraproject.org/cloud/download
curl -L -o fedora.qcow2 <Fedora-Cloud-Base-Generic-…x86_64.qcow2 URL>
qemu-img create -f qcow2 -b fedora.qcow2 -F qcow2 disk.qcow2 40G

# SSH key and cloud-init seed (user "dev", passwordless sudo)
ssh-keygen -t ed25519 -N '' -C turtle-vm -f vm_key
sed "s|<contents of vm_key.pub>|$(cat vm_key.pub)|" \
    ~/path/to/turtle-shell/turtle-tools/vm/user-data > user-data
printf 'instance-id: turtle-vm-1\nlocal-hostname: turtle-vm\n' > meta-data
cloud-localds seed.img user-data meta-data
```

## 3. Install the build and test dependencies

Boot the base image once by hand (this is the only time you start QEMU yourself):

```sh
cd ~/vms/turtle
qemu-system-x86_64 -enable-kvm -cpu host -smp 4 -m 4G \
  -drive file=disk.qcow2,if=virtio -drive file=seed.img,if=virtio,format=raw \
  -nic user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:2222-:22 \
  -display none -daemonize -pidfile vm.pid
# wait ~30 s for cloud-init, then:
ssh -p 2222 -i vm_key -o StrictHostKeyChecking=no dev@127.0.0.1
```

Inside the VM:

```sh
sudo dnf -y upgrade
sudo dnf -y install dnf-plugins-core
sudo dnf -y builddep gnome-shell gnome-control-center
sudo dnf -y install gnome-shell mutter-devel mutter-tests python3-dbusmock \
    nautilus gnome-text-editor sassc git rsync gdb \
    gnome-control-center blueprint-compiler
sudo poweroff
```

The VM's `gnome-shell` and `mutter` must be the same version this branch targets (51.2 today).

## 4. Create the pool

From the repo:

```sh
./turtle vm init --count auto      # copies the base image into vm1..vmN, writes .turtle.local.json
./turtle vm test dock              # boots vm1, builds, runs one test
./turtle vm suite                  # everything, across all VMs
```

`./turtle vm init` refuses to run while the base VM is still running. After a later `dnf upgrade` of the base image, run `./turtle vm init --force` to refresh the VMs from it.

## Troubleshooting

- **`timed out waiting for SSH`**: look at `_work/vms/vmN/serial.log`.
- **`systemd-run: Failed to connect to bus`**: you're in a session without a systemd user manager (e.g. a bare SSH login); run from your desktop session's terminal, or enable lingering for your user.
- **A VM got into a bad state**: `./turtle vm reset vmN --up` restores the clean copy.
