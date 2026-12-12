# COPR make_srpm entry point for turtle-shell.
# COPR invokes: make -f .copr/Makefile srpm outdir="<outdir>" spec="<spec>"
#
# Can also be run directly in a VM or build container:
#   make -f .copr/Makefile srpm outdir=/tmp/srpm-out

ROOT := $(abspath $(dir $(lastword $(MAKEFILE_LIST)))/..)
SPEC_IN := $(ROOT)/packaging/fedora/turtle-shell.spec
VERSION := $(shell sed -n 's/^Version:[[:space:]]*//p' "$(SPEC_IN)" | head -n1)

# Override RELEASE=... when building a tagged release (e.g. RELEASE=0.1.alpha1).
RELEASE ?=
CHANNEL ?=
outdir ?= $(ROOT)/_work/srpm
SUBPROJECT_CACHE ?=

.PHONY: srpm

srpm:
	@set -eu; \
	if ! command -v git >/dev/null 2>&1 || ! command -v python3 >/dev/null 2>&1; then \
	    dnf -y install git-core python3; \
	fi; \
	GIT_SHA=$$(git -C "$(ROOT)" rev-parse --short=8 HEAD 2>/dev/null || echo unknown); \
	REL="$(RELEASE)"; \
	CHAN="$(CHANNEL)"; \
	if [ -z "$$REL" ]; then \
	    GIT_DATE=$$(TZ=UTC git -C "$(ROOT)" show -s --format=%cd --date=format-local:%Y%m%d%H%M%S HEAD 2>/dev/null || date -u +%Y%m%d%H%M%S); \
	    REL="0.1.$${GIT_DATE}git$${GIT_SHA}"; \
	    [ -n "$$CHAN" ] || CHAN="nightly"; \
	else \
	    [ -n "$$CHAN" ] || CHAN="release"; \
	fi; \
	mkdir -p "$(outdir)"; \
	WORK=$$(mktemp -d); \
	trap 'rm -rf "$$WORK"' EXIT; \
	STAGE="$$WORK/turtle-shell-$(VERSION)"; \
	mkdir -p "$$STAGE" "$$WORK/rpmbuild/SOURCES" "$$WORK/rpmbuild/SPECS" "$$WORK/rpmbuild/SRPMS"; \
	if [ -d "$(ROOT)/.git" ] || [ -f "$(ROOT)/.git" ]; then \
	    git -C "$(ROOT)" archive --format=tar HEAD | tar -xf - -C "$$STAGE"; \
	else \
	    tar -C "$(ROOT)" \
	        --exclude='./.git' --exclude='./_work' --exclude='./ref' \
	        --exclude='./.claude' --exclude='./build' --exclude='./_build' \
	        -cf - . | tar -xf - -C "$$STAGE"; \
	fi; \
	rm -rf "$$STAGE/ref" "$$STAGE/_work" "$$STAGE/.agents" "$$STAGE/.claude"; \
	CACHE_ARG=""; \
	if [ -n "$(SUBPROJECT_CACHE)" ]; then CACHE_ARG="--cache-dir $(SUBPROJECT_CACHE)"; fi; \
	python3 "$(ROOT)/packaging/vendor-subprojects.py" --root "$$STAGE" $$CACHE_ARG; \
	tar -C "$$WORK" -czf "$$WORK/rpmbuild/SOURCES/turtle-shell-$(VERSION).tar.gz" "turtle-shell-$(VERSION)"; \
	sed -e "s|^Release:.*|Release:        $$REL%{?dist}|" \
	    -e "s|^%global turtle_channel .*|%global turtle_channel $$CHAN|" \
	    -e "s|^%global turtle_git_sha .*|%global turtle_git_sha $$GIT_SHA|" \
	    -e 's|^Source0:.*|Source0:        turtle-shell-$(VERSION).tar.gz|' \
	    "$(SPEC_IN)" > "$$WORK/rpmbuild/SPECS/turtle-shell.spec"; \
	rpmbuild -bs \
	    --define "_topdir $$WORK/rpmbuild" \
	    --define "_srcrpmdir $(outdir)" \
	    "$$WORK/rpmbuild/SPECS/turtle-shell.spec"
