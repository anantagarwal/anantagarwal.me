---
author: Anant Agarwal
pubDatetime: 2026-12-05T13:32:00Z
title: "Event-Based Integration Pitfalls"
featured: false
draft: false
tags:
  - event-driven-architecture
  - distributed-systems
  - kafka
  - messaging
description: "Practical pitfalls and patterns when moving from synchronous HTTP/REST APIs to asynchronous event-driven systems across Kafka, RabbitMQ, and cloud brokers."
---

Moving from synchronous HTTP/REST calls to an event-driven architecture does not eliminate failure: it changes where failure hides. In REST, a broken downstream service throws a `500` back at the caller. With a message broker, the caller gets an immediate `ack`, and the real problems show up hours later as duplicate rows, out-of-order state, stalled partitions, or silent data loss.

Most of those surprises come from one root misconception: teams assume the broker will give them "exactly-once" delivery and clean temporal ordering out of the box. In practice, you are almost always building on **at-least-once delivery**, which means reliability has to live in your contracts, your database transactions, and your consumer code.

## Contracts, semantics, and schema evolution

The first source of coupling in event-driven systems is mixing up **commands** and **events**:

- **Command**: `"PlaceOrder"`. A request directed at a specific service that expects an action.
- **Event**: `"OrderPlaced"`. A past-tense fact announcing something that already happened, with no expectation of who is listening.

When a producer publishes a command disguised as an event, it starts assuming what the consumer will do next. That creates implicit temporal coupling: the producer behaves as if the downstream work has already happened, even when the consumer is down or lagging behind.

The second mental shift is **queue semantics vs. log semantics**. Traditional queues like RabbitMQ or ActiveMQ delete a message once a consumer acknowledges it, and competing consumers on the same queue break strict ordering. Log-based brokers like Kafka append messages to partitioned logs, preserve order within a partition, and let consumers replay history by resetting offsets.

Replayability is also why **schema evolution** hurts more in messaging than in REST. In HTTP, you only talk to live servers. In an event log, you may need to replay events from six months ago alongside events produced five seconds ago:

- **Backwards compatibility**: New consumers must still parse old messages from history or lagging producers.
- **Forward compatibility**: Old consumers must tolerate new producers adding fields.

JSON handles additive forward compatibility reasonably well if consumers ignore unknown fields, while Java serialization breaks on almost any class change. Whatever format you choose (Protobuf, Avro, or JSON Schema), put a Schema Registry or AsyncAPI contract check in CI/CD and test against real historical payloads. A single unannounced schema categorization change can cause hours of downstream downtime when consumers suddenly fail to deserialize every new event.

## Reliability: dual writes, duplicates, and ordering

Once your contracts are solid, the hardest bugs sit at the boundary between your database and the broker.

### The dual-write problem

A service updates its own database and publishes an event. Because a database commit and a broker publish cannot share a distributed transaction (outside of legacy two-phase commit setups), one can succeed while the other fails, leaving your system permanently out of sync.

Two patterns solve this reliably on the producer side:

- **Transactional Outbox**: Write the domain update and an outbox row in the same local database transaction. A background poller reads unpublished rows, sends them to the broker, and marks them sent. Because the poller can crash after sending and before marking, the outbox accepts duplicate sends.
- **Change Data Capture (CDC)**: Tools like Debezium tail the database transaction log and stream changes to Kafka. Raw CDC on business tables couples consumers to your internal schema, so the cleanest setup pairs CDC with an outbox table (for example, Debezium's outbox router) so you publish clean domain events without polling overhead.

### Duplicates and idempotency

Network blips between producer and broker, or broker and consumer, guarantee that messages will be delivered more than once. Broker features like Kafka's idempotent producer (`enable.idempotence=true`) only deduplicate retries within a single producer session; they do not protect consumers from redeliveries or duplicate business requests.

Consumers must be idempotent:

1. Include a unique **idempotency key** (UUID or entity-scoped sequence number) on every message.
2. On the consumer side, use the **Inbox pattern** (record processed message IDs in the same DB transaction as the state change) or make the operation naturally idempotent.
3. Prefer **integration events** (state snapshots, like `"new stock level: 50"`) over **workflow deltas** (`"sold quantity: 5"`). Applying a snapshot twice converges to the same state, though snapshots carry a trade-off: larger payloads and a higher risk of leaking sensitive fields to consumers that do not need them.

```mermaid
flowchart LR
  subgraph prod["Producer boundary"]
    P["Producer service"]
    PDB["App DB + Outbox<br/>(atomic commit)"]
    Relay["Poller / Debezium"]
  end
  Broker["Message broker"]
  subgraph cons["Consumer boundary"]
    C["Consumer service"]
    CDB["Consumer DB + Inbox<br/>(atomic commit)"]
  end

  P --> PDB
  PDB -.-> Relay
  Relay --> Broker
  Broker -.-> C
  C --> CDB

  classDef data stroke-width:2px;
  classDef control stroke-width:2px;
  class PDB,CDB data;
  class Relay,Broker control;
```

### Ordering and race conditions

Even with partition keys, ordering is fragile:

- **Producer-side races**: Two concurrent HTTP threads mutating the same entity can write to the DB and emit events in opposite orders. Capturing an `observed_at` timestamp at request entry helps diagnose races, but wall-clock timestamps across servers suffer from clock skew. A **monotonic version or sequence number** incremented in the database transaction is far more reliable.
- **Consumer-side races**: Two consumers processing updates for the same entity in parallel will overwrite each other. Use the entity ID as the partition key (or ordering key) so one consumer handles one entity sequentially, and back it up with **optimistic locking** (a `version` column in the database) so stale events cannot overwrite newer state.

## Failure modes: poison pills, retries, and storms

In REST, a bad payload fails a single request. In a stream, a single unparseable **poison pill** message can stall an entire partition and block multiple downstream teams.

A practical consumer error-handling ladder goes from simplest to most explicit:

1. **Ignore (with metrics)**: Only for high-frequency, non-critical updates (like telemetry). Track a `"last successfully processed"` timestamp and alert if it stalls.
2. **Bounded retries with backoff**: Never retry infinitely in memory. In Kafka, if slow retries exceed `max.poll.interval.ms`, the broker assumes the consumer is dead, triggers a consumer group rebalance, and hands the exact same failing batch to another consumer in a **rebalance storm**. Use non-blocking **retry topics/queues** (for example, 1-minute and 15-minute delays) so one failing message does not head-of-line block valid messages behind it.
3. **Log and alert (without PII)**: Never dump raw payloads containing sensitive data into logs. Log correlation IDs and error classes, and wire them to alerts.
4. **Dead Letter Queue (DLQ)**: Park messages that exhaust retries for manual inspection. In practice, DLQs are rarely replayed blindly: by the time someone fixes the bug, newer events for the same entity have often already succeeded, so replaying the old DLQ entry would overwrite newer state.
5. **Emit a failure business event**: In workflows, publish an explicit event like `"PaymentFailed"` so upstream or compensating services can react, and pair choreographed chains with **timeout monitors** so a silent drop does not leave a saga stuck forever.

```mermaid
flowchart LR
  Main["Main topic"] --> Cons["Primary consumer"]
  Cons ==>|"success"| Done["Commit & continue"]
  Cons -.->|"fail"| R1["Retry topic (1m)"]
  R1 -.->|"still failing"| R2["Retry topic (15m)"]
  R2 -.->|"exhausted"| DLQ["Dead letter queue"]

  classDef ok stroke-width:2px;
  classDef bad stroke-width:2px;
  class Done ok;
  class DLQ bad;
```

### Message storms and oversized payloads

Two operational traps routinely take down production clusters:

- **Batch-to-stream migrations**: Turning a nightly batch job into an event stream can dump millions of messages into a broker in seconds. Always throttle and stagger initial backfills.
- **Infinite event loops**: System A emits an event that triggers System B, which emits an event that triggers System A again. In one real production incident, adding cheese to a shopping cart triggered a recommendation to add cheese paper; because cheese paper was also categorized as cheese, the feedback loop flooded and brought down the entire Kafka cluster. Rate limiting and trace-level loop detection are your circuit breakers.
- **Oversized batches and payloads**: Processing massive payloads in parallel (such as 1,000-item order events) can trigger out-of-memory crashes across consumers. Keep batch sizes (`max.poll.records`) conservative and offload large payloads with the Claim Check pattern.

## Architecture, privacy, and observability

### Orchestration vs. choreography

When a business process spans multiple services, you have two ways to coordinate it:

- **Orchestration**: A central coordinator sends commands, receives replies or events, and owns error recovery and retries. It is easier to debug and reason about, at the cost of a central component.
- **Choreography**: Services react to each other's events with no central coordinator. It keeps services decoupled, but error handling is scattered and requires explicit timeout monitoring to catch broken chains.

If you need synchronous-style **request-reply** over messaging, attach a **correlation ID** to track replies, and never block a thread waiting on a downstream consumer that might be down. Either enforce a strict timeout or persist saga state and resume when the reply arrives.

### Privacy and large payloads

Broadcasting events means every subscriber sees the payload, which creates compliance and scaling headaches:

- **Authorize per topic or channel**, not just at the broker connection level.
- **Claim Check pattern**: Publish only the entity ID (or a blob URI) in the event, and let authorized consumers fetch details from an API or object store (like S3 or GCS). This solves both PII exposure and broker payload limits (such as SQS's 256 KB cap or Kafka's 1 MB default).
- **Per-user encryption and compacted topics**: Encrypt sensitive fields with per-person keys so you can honor deletion requests by destroying the key, and use Kafka log compaction with tombstones to remove stale records. Keep in mind that consumers still need a materialized view or state store to query compacted topics; Kafka is not a general-purpose database.

### Distributed tracing

Without distributed tracing, debugging a message storm or a slow fan-out across five services is guesswork. Propagate OpenTelemetry trace context (`traceparent`) inside message headers so a single trace follows the request from the initial HTTP call through every broker hop and consumer.

## How open-source and cloud brokers compare

Moving to a managed cloud messaging service removes cluster operations, not distributed systems pitfalls. Here is how common open-source and cloud brokers handle these problems, and what you still have to build yourself:

| System                          | What it solves out of the box                                                                                                | What it does not solve                                                                                | How to work around it                                                                                      |
| :------------------------------ | :--------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------- |
| **Apache Kafka**                | Partition-level ordering, log retention and replay, log compaction, Schema Registry integration, Kafka-to-Kafka transactions | Global ordering across partitions, business-level deduplication, non-blocking retries, DB dual writes | Partition by entity ID, use Outbox/Debezium + Inbox table, add delayed retry topics + DLQ                  |
| **RabbitMQ**                    | Flexible routing (exchanges/bindings), per-message TTL and dead-letter exchanges (DLX), ack/nack flow control                | Competing-consumer ordering, long-term log replay, large payloads, DB dual writes                     | Use consistent-hash exchanges or single-active-consumer for order, Outbox + Inbox, Claim Check             |
| **ActiveMQ**                    | Traditional JMS queues/topics, XA / two-phase commit support, built-in scheduled/delayed redelivery and DLQs                 | High-throughput horizontal log replay, schema governance, cloud-native scaling                        | Keep XA limited to legacy needs; prefer Outbox + idempotent consumers and external schema checks           |
| **AWS SQS / SNS / EventBridge** | Zero cluster ops, built-in DLQs (`maxReceiveCount`), EventBridge schema registry, 5-min dedup window on SQS FIFO             | Ordering/dedup on SQS Standard, dedup beyond 5 min on FIFO, 256 KB payload limit, DB dual writes      | Use Outbox/DynamoDB Streams, store payloads > 256 KB in S3 (Claim Check), handle idempotency in DB         |
| **GCP Pub/Sub**                 | Global serverless fan-out, built-in DLQ topics, exponential backoff retries, optional ordering keys and schema validation    | Exactly-once to external DBs, strict ordering without head-of-line blocking, 10 MB payload limit      | Use ordering keys carefully (watch partition stalls), Outbox + idempotent consumer writes, GCS Claim Check |
| **Azure Service Bus**           | Sessions for FIFO ordering, built-in DLQs, duplicate detection window (`MessageId`), scheduled messages for delayed retries  | Dedup beyond configured window, DB dual writes, payloads beyond tier limits (256 KB / 1 MB / 100 MB)  | Pair sessions with optimistic locking in DB, Outbox pattern, Azure Blob Storage for Claim Check            |

---

Event-based integration pays off when you stop expecting the broker to enforce consistency for you. Design for at-least-once delivery from day one, keep your DB writes and events atomic through an outbox, protect every consumer with idempotency and bounded retries, and wire up tracing before your first message storm hits production.
