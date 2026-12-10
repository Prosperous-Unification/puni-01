#!/usr/bin/env bun
import { runInfraShell } from '../../shell-driver';

// The VM scenario orchestrates existing rollback, timers and process fault injection.
process.exitCode = await runInfraShell(import.meta.path);
