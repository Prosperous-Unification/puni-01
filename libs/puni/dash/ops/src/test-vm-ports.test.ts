import { describe, expect, test } from 'bun:test';
import { bootCommand, forwardedPorts } from './test-vms.resource';

describe("[p30] a test VM's forwarded ports", () => {
  test("its boot script forwards Clawpatrol's WireGuard and dashboard ports, and every listed port", () => {
    const network = bootCommand[bootCommand.indexOf('-netdev') + 1];
    expect(network).toContain('hostfwd=udp::51820-:51820');
    expect(network).toContain('hostfwd=tcp::8080-:8080');
    for (const { protocol, port } of forwardedPorts) {
      expect(network).toContain(`hostfwd=${protocol}::${String(port)}-:${String(port)}`);
    }
  });
});
