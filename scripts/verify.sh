#!/bin/sh
set -eu

vp run cms:prepare
vp install --frozen-lockfile
vp run ready
vp run --filter @tancommerce/create smoke
