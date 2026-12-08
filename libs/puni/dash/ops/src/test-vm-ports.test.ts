import { describe, expect, test } from 'bun:test';
import { bootScript, forwardedPorts } from './test-vms.resource';

describe("[p30] a test VM's forwarded ports", () => {
  test("its boot script forwards Clawpatrol's WireGuard and dashboard ports, and every listed port", () => {
    expect(bootScript).toContain('hostfwd=udp::51820-:51820');
    expect(bootScript).toContain('hostfwd=tcp::8080-:8080');
    for (const { protocol, port } of forwardedPorts) {
      expect(bootScript).toContain(`hostfwd=${protocol}::${String(port)}-:${String(port)}`);
    }
  });
});
