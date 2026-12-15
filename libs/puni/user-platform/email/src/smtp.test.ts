import { expect, onTestFinished, test } from 'bun:test';
import { rejects } from 'node:assert/strict';

interface Received {
  readonly from: string;
  readonly to: readonly string[];
  readonly text: string;
}

interface Conversation {
  buffer: string;
  from: string;
  to: string[];
  /** The lines of the message, while the client sends it. */
  lines?: string[] | undefined;
}

/** Answers one line of the client's, and says what to answer. */
function answerLine(conversation: Conversation, line: string, received: Received[]): string {
  if (conversation.lines !== undefined) {
    if (line !== '.') {
      conversation.lines.push(line);
      return '';
    }
    const { from, to, lines } = conversation;
    received.push({ from, to, text: lines.join('\n') });
    conversation.lines = undefined;
    return '250 taken\r\n';
  }
  const command = line.toUpperCase();
  if (command.startsWith('MAIL FROM:')) {
    conversation.from = line.slice('MAIL FROM:'.length);
  } else if (command.startsWith('RCPT TO:')) {
    conversation.to.push(line.slice('RCPT TO:'.length));
  } else if (command === 'DATA') {
    conversation.lines = [];
    return '354 go on\r\n';
  } else if (command === 'QUIT') {
    return '221 bye\r\n';
  }
  return '250 smtp.example\r\n';
}

/** An SMTP server on this machine that takes every message, and what it took. */
function openSmtpServer() {
  const received: Received[] = [];
  const conversations = new WeakMap<object, Conversation>();
  const server = Bun.listen({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      open(socket) {
        conversations.set(socket, { buffer: '', from: '', to: [] });
        socket.write('220 smtp.example ready\r\n');
      },
      // eslint-disable-next-line id-denylist -- Bun names the handler of what a socket receives so
      data(socket, chunk) {
        const conversation = conversations.get(socket);
        if (conversation === undefined) return;
        conversation.buffer += chunk.toString();
        let end = conversation.buffer.indexOf('\r\n');
        while (end !== -1) {
          const line = conversation.buffer.slice(0, end);
          conversation.buffer = conversation.buffer.slice(end + 2);
          end = conversation.buffer.indexOf('\r\n');
          const answer = answerLine(conversation, line, received);
          if (answer !== '') socket.write(answer);
          if (answer.startsWith('221')) socket.end();
        }
      },
    },
  });
  onTestFinished(() => {
    server.stop(true);
  });
  return { url: `smtp://127.0.0.1:${String(server.port)}`, received };
}

test('[p10] the SMTP sender hands the message to the server, from its address to the one given', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createSmtpSender } = await import('./smtp.repository');
  const { url, received } = openSmtpServer();
  const sender = createSmtpSender({ url, from: 'auth@puni.example' });
  await sender.send({ to: 'ada@people.example', subject: 'Verify your address', text: 'Open it.' });

  expect(received).toHaveLength(1);
  const [message] = received;
  expect(message?.from).toBe('<auth@puni.example>');
  expect(message?.to).toEqual(['<ada@people.example>']);
  expect(message?.text).toContain('Subject: Verify your address');
  expect(message?.text).toContain('Open it.');
});

test('[p10] the SMTP sender refuses a subject with a line break, and sends nothing', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createSmtpSender } = await import('./smtp.repository');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { PuniEmailHeaderBroken } = await import('./failures');
  const { url, received } = openSmtpServer();
  const sender = createSmtpSender({ url, from: 'auth@puni.example' });
  const subject = 'Hi\r\nBcc: eve@evil.example';
  await rejects(
    sender.send({ to: 'ada@people.example', subject, text: '' }),
    PuniEmailHeaderBroken,
  );
  expect(received).toEqual([]);
});
