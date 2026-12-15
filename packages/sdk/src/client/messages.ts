/** A broker message as the client reads it, whichever envelope carried it. */
export interface BrokerMessage {
  /** The message's own id: the kind 4's, or the NIP-17 inner message's. */
  id: string;
  tags: string[][];
  /** The broker clock, unix seconds. */
  createdAt: number;
  /** The content as plain text: a kind 4's decrypted on demand, a NIP-17 message's as it came. */
  text: () => Promise<string>;
}
