#!/usr/bin/env bun
import { runInfraShell } from '../../shell-driver';

// The VM scenario runs the existing SSH identity and forwarding probes.
process.exitCode = await runInfraShell(import.meta.path);
