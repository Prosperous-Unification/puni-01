#!/usr/bin/env bun
import { runInfraShell } from '../../shell-driver';

// The VM scenario exercises the existing firewall probes from several namespaces.
process.exitCode = await runInfraShell(import.meta.path);
