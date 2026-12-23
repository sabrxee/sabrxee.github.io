# libproot.so and libproot_loader.so
proot (GPL-2.0), source: https://github.com/termux/proot commit 334e5204577288cb7c526be65b6668afde0aae95,
statically linked with talloc 2.4.2 (LGPL-3.0, from the Ubuntu source archive).
Built with Android NDK r27c for arm64-v8a. The only source change is adding `#include <string.h>` to
extension/ashmem_memfd/ashmem_memfd.c. Make flags: PROOT_UNBUNDLE_LOADER=/nonexistent HAS_LOADER_32BIT=
