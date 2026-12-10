#!/usr/bin/env bun
import { runInfraShell } from '../../shell-driver';

// The VM scenario exercises the existing systemd and nftables probes.
process.exitCode = await runInfraShell(import.meta.path);
