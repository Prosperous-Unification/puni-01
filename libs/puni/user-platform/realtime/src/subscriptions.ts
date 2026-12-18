import type { PuniTopic } from '@puni-monorepo/user-platform-contracts';

export interface PuniSubscriptions {
  readonly connectionsByTopic: Map<PuniTopic, Set<string>>;
  readonly topicsByConnection: Map<string, Set<PuniTopic>>;
}

export function createSubscriptions(): PuniSubscriptions {
  return { connectionsByTopic: new Map(), topicsByConnection: new Map() };
}

export function addSubscription(
  subscriptions: PuniSubscriptions,
  connection: string,
  topic: PuniTopic,
): void {
  const connections = subscriptions.connectionsByTopic.get(topic) ?? new Set();
  subscriptions.connectionsByTopic.set(topic, connections.add(connection));
  const topics = subscriptions.topicsByConnection.get(connection) ?? new Set();
  subscriptions.topicsByConnection.set(connection, topics.add(topic));
}

export function removeSubscription(
  subscriptions: PuniSubscriptions,
  connection: string,
  topic: PuniTopic,
): void {
  const connections = subscriptions.connectionsByTopic.get(topic);
  connections?.delete(connection);
  if (connections?.size === 0) subscriptions.connectionsByTopic.delete(topic);
  const topics = subscriptions.topicsByConnection.get(connection);
  topics?.delete(topic);
  if (topics?.size === 0) subscriptions.topicsByConnection.delete(connection);
}

export function removeSubscriptionsOf(subscriptions: PuniSubscriptions, connection: string): void {
  for (const topic of subscriptions.topicsByConnection.get(connection) ?? []) {
    removeSubscription(subscriptions, connection, topic);
  }
}

export function subscribersOf(
  subscriptions: PuniSubscriptions,
  topic: PuniTopic,
): readonly string[] {
  return [...(subscriptions.connectionsByTopic.get(topic) ?? [])];
}
