export interface PuniEmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
}

export interface PuniEmailSender {
  send(message: PuniEmailMessage): Promise<void>;
}
