#!/usr/bin/env bun
import { runInfraShell } from '../../shell-driver';

// The VM scenario runs the existing network and service probes across namespaces.
process.exitCode = await runInfraShell(import.meta.path);
