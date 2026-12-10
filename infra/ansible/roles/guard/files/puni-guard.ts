#!/usr/local/bin/bun
import { runInfraShell } from '../../../shell-driver';

// Guard's rollback coordinates flock, systemd, SSH and nftables on the node.
process.exitCode = await runInfraShell(import.meta.path);
