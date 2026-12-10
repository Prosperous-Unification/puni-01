#!/usr/local/bin/bun
import { runInfraShell } from '../../../shell-driver';

// The mode command keeps its atomic policy update and recovery around the system tools.
process.exitCode = await runInfraShell(import.meta.path);
