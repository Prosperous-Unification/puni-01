import { readFileSync } from 'node:fs';

/**
 * Direct I/O for the loop device of CI's disk: `on IMAGE` turns it on for the one device that holds
 * the image and checks that it took, and refuses where none or more than one does; `read IMAGE`
 * prints it, a line for each device, and changes nothing. Its unit runs `on` after the mount and at
 * boot; the role's converge runs `read`.
 */
function devicesOf(image: string): string[] {
  const listed = Bun.spawnSync(
    ['losetup', '--noheadings', '--output', 'NAME', '--associated', image],
    {
      stderr: 'inherit',
    },
  );
  if (listed.exitCode !== 0) throw new Error(`losetup could not list the loop devices of ${image}`);
  return listed.stdout.toString().split('\n').filter(Boolean);
}

const directIoOf = (device: string): string =>
  readFileSync(`/sys/block/${device.replace(/^\/dev\//u, '')}/loop/dio`, 'utf8').trim();

function run([mode, image]: readonly string[]): void {
  if (image === undefined || (mode !== 'on' && mode !== 'read')) {
    throw new Error('give on or read, and the image of CI disk');
  }
  const devices = devicesOf(image);
  if (mode === 'read') {
    for (const device of devices) console.log(directIoOf(device));
    return;
  }
  const [device] = devices;
  if (device === undefined || devices.length !== 1) {
    throw new Error(`${image} is held by ${String(devices.length)} loop devices, not one`);
  }
  const set = Bun.spawnSync(['losetup', '--direct-io=on', device], { stderr: 'inherit' });
  if (set.exitCode !== 0) throw new Error(`losetup could not turn direct I/O on for ${device}`);
  if (directIoOf(device) !== '1') throw new Error(`${device} still has direct I/O off`);
}

try {
  run(Bun.argv.slice(2));
} catch (error) {
  console.error(`ci-disk-direct-io: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
