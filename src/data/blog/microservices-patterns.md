---
author: Anant Agarwal
pubDatetime: 2026-12-05T13:54:33Z
title: "Seven Microservices Patterns: The Problems That Follow the Split"
featured: false
draft: false
tags:
  - microservices
  - distributed-systems
  - architecture
  - system-design
description: "Seven core microservices patterns explained through one e-commerce story, showing how each fix solves one problem and introduces the next."
---

An online store splits from a monolith into five services with five small databases. Six months later, the order page is slower, an item is reserved for an order that was never paid, and an order was saved but never shipped.

Splitting the code is the easy part; the hard problems appear the day after. Each pattern below fixes one specific problem, and each fix creates the next problem. Every pattern has a price, and the senior skill is knowing which problem you actually have.

## The Seven Patterns

### 1. Strangler Fig Pattern

**Problem:** Getting out of the monolith. A full rewrite ships nothing for months while the old system keeps changing, and the final cutover becomes the riskiest day of the year.

```mermaid
flowchart LR
  Client["Client"] --> Router["Thin Router"]
  Router -- "New routes" --> Search["Search Service"]
  Router -- "Remaining routes" --> Monolith["Legacy Monolith"]

  classDef control stroke-width:2px;
  classDef ok stroke-width:2px;
  class Router control;
  class Search ok;
```

**How it works:**

- Put a thin routing layer in front of the monolith, initially passing all requests through.
- Rebuild one slice (for example, product search) as a standalone service and route only those requests to it.
- If something breaks, flip that single route back to the monolith.
- Move routes over piece by piece until the monolith is empty, like a strangler fig replacing a host tree.

**Don't use when:** The system is small enough to rewrite in a few weeks. The routing layer and dual-running period are unnecessary machinery, and keeping data synchronized between the monolith and extracted services adds real overhead.

### 2. API Composition

**Problem:** Each service owns its database and nobody else may touch it. The order details page needs data from four databases, which used to be a single SQL join.

```mermaid
flowchart LR
  Client["Client"] --> Composer["API Composer"]
  Composer --> OrderSvc["Order Service"]
  Composer --> CustSvc["Customer Service"]
  Composer --> ProdSvc["Product Service"]
  OrderSvc --> OrderDB[("Order DB")]
  CustSvc --> CustDB[("Customer DB")]
  ProdSvc --> ProdDB[("Product DB")]

  classDef control stroke-width:2px;
  classDef data stroke-width:2px;
  class Composer control;
  class OrderDB,CustDB,ProdDB data;
```

**How it works:**

- A composer component calls each service in parallel and stitches the answers into one response.
- Think of a waiter visiting each kitchen station and bringing back a single plate.

**Costs:**

- The page is only as fast as the slowest service in the fan-out.
- You must decide whether to return a partial page or fail the whole request when one service is down.

**Don't use when:** You need to filter, paginate, or sort across services (for example, "orders over ₹5,000 from customers in Mumbai"), because the composer would have to pull huge datasets into memory to join them.

### 3. Saga Pattern

**Problem:** Writing across services. Creating an order, reserving an item, and charging a card span three databases, and no single ACID transaction covers them. If payment fails, the item stays reserved, so on a sale day thousands of items get locked by unpaid orders.

```mermaid
sequenceDiagram
  autonumber
  participant O as Orchestrator
  participant Ord as Order Service
  participant Inv as Inventory Service
  participant Pay as Payment Service
  O->>Ord: Create order (pending)
  O->>Inv: Reserve item
  O->>Pay: Charge card
  Pay-->>O: Payment failed
  O->>Inv: Release item (undo)
  O->>Ord: Cancel order (undo)
```

**How it works:**

- Break the workflow into a chain of local transactions, one per service, each paired with an undo step called a **compensating action**.
- If charging the card fails, run the compensating actions backward: release the item, then cancel the order.
- A saga does not roll back; it moves forward into a corrected state. Because backward recovery cannot itself be rolled back, compensating actions must be **idempotent and retryable** so they eventually succeed.
- **Orchestration:** One coordinator tells each service what to do next.
- **Choreography:** Each service reacts to the previous service's event via a message broker.

**Cost:** Other users can briefly see half-finished state (such as a pending order before it is cancelled). A saga is not a drop-in replacement for a database transaction; if intermediate states must never be visible, rethink your service boundaries.

### 4. Transactional Outbox

**Problem (the dual write):** Each saga step saves to its own database and publishes an event. Those are two writes to two separate systems. If the service crashes between them, the order exists in the database, but the event never leaves: no error, no alarm. Swapping the order does not help either; publishing first and failing to save starts downstream work for an order that does not exist.

```mermaid
flowchart LR
  subgraph tx["Single Local Transaction"]
    OrderSvc["Order Service"] --> OrdersTbl[("Orders Table")]
    OrderSvc --> OutboxTbl[("Outbox Table")]
  end
  OutboxTbl -. "Poll / CDC" .-> Relay["Outbox Relay"]
  Relay --> Broker["Message Broker"]
  Broker -. "At-least-once" .-> Consumer["Idempotent Consumer"]

  classDef control stroke-width:2px;
  classDef data stroke-width:2px;
  class OrderSvc,Relay control;
  class OrdersTbl,OutboxTbl data;
```

**How it works:**

- Add an outbox table in the same database as your business data, and write both the business row and the event row in a single local transaction.
- A separate relay process reads the outbox (either by polling or tailing the database transaction log via CDC) and publishes events to the broker.
- If the broker or relay is down, rows wait safely in the table until it recovers.

**Fine print:** The relay can publish an event and crash before marking the row as sent, so events can arrive more than once (**at-least-once delivery**). Consumers must track processed event IDs (ideally in a deduplication table updated in the same local transaction as their business write) and ignore duplicates (**idempotency**). You will also want a periodic cleanup or archival job so the outbox table does not grow unbounded.

**Skip when:** Losing a message is harmless, such as best-effort cache hints or non-critical metrics.

### 5. CQRS

**Problem:** On a sale day, millions of refreshes of the composed order page fan out into four service calls each. Those reads hit the same databases that handle new orders, slowing down the writes that actually earn money.

```mermaid
flowchart LR
  Cmd["Write Requests"] --> WriteSvc["Write Service"]
  WriteSvc --> WriteDB[("Normalized Write DB")]
  WriteDB -. "Events via Outbox" .-> Projector["Read Projector"]
  Projector --> ReadDB[("Denormalized Read DB")]
  Query["Read Requests"] ==> ReadSvc["Query Service"]
  ReadSvc ==> ReadDB

  classDef control stroke-width:2px;
  classDef data stroke-width:2px;
  class WriteSvc,Projector control;
  class WriteDB,ReadDB data;
```

**How it works:**

- **Command Query Responsibility Segregation** separates commands (which change state) from queries (which only read) so they do not share a model or database.
- The write side stays normalized and focused on business rules.
- The read side is a separate store shaped like the UI (order, customer name, product, and status in one row), kept current by listening to events delivered reliably via the outbox.
- You get one fast read, no cross-service fan-out, and independent scaling for reads and writes.

**Cost:** The read side lags slightly behind the write side (eventual consistency), so a user may briefly not see an order they just placed.

**Overkill when:** Most screens are simple and traffic is modest. Start with one database and split only the read paths that actually hurt.

### 6. Event Sourcing

**Problem:** A normal database overwrites state in place: `placed -> paid -> shipped -> cancelled` leaves only `cancelled`. When a customer says "I never cancelled this order," you cannot answer what happened because the history is gone.

```mermaid
flowchart LR
  Cmd["Command:<br/>Place / Pay / Ship"] --> Handler["Command Handler"]
  Handler -- "Append" --> Store[("Event Store<br/>(Immutable Log)")]
  Store -. "Replay + Snapshots" .-> State["Current State"]
  Store -. "Project" .-> ReadModel[("CQRS Read Model")]

  classDef control stroke-width:2px;
  classDef data stroke-width:2px;
  class Handler control;
  class Store,ReadModel data;
```

**How it works:**

- Store the history, not just the latest result: append every state change as an immutable event (`OrderPlaced`, `PaymentReceived`, `OrderShipped`, `OrderCancelled`).
- Current state is computed by replaying events from the start, much like a bank computing an account balance from a ledger of transactions.
- Save periodic snapshots so you only replay events that arrived after the last snapshot.
- CQRS read models become different projections of the same event log, and you can build brand-new read models years later from historical events.

**Costs:**

- Events are permanent, so changing their schema later requires versioning or upcasting old events.
- Ad-hoc queries like "orders over ₹5,000" cannot run efficiently against an append-only log and require a CQRS read model.

**Use where history has value:** Financial ledgers, audit trails, and bookings. Avoid it for data where only the current value matters, like a user's profile picture.

### 7. Sidecar Pattern

**Problem:** As the architecture grows to 40 services written in four languages, every service still needs the same cross-cutting jobs: shipping logs, fetching secrets, and securing service-to-service traffic. Building them into each service means writing the logic four times, upgrading it 40 times, and risking a shared-library bug crashing the host service.

```mermaid
flowchart TB
  subgraph pod["Kubernetes Pod"]
    App["Business Service<br/>(Any Language)"] <--> Sidecar["Sidecar Proxy<br/>(Logs, Secrets, mTLS)"]
  end
  Sidecar -.-> Logs["Log Collector"]
  Sidecar -.-> Vault["Secrets Store"]
  Sidecar <--> Other["Other Service Pod"]

  classDef control stroke-width:2px;
  classDef ok stroke-width:2px;
  class App control;
  class Sidecar ok;
```

**How it works:**

- Move cross-cutting jobs into a second process running alongside the service in the same deployment unit (for example, a Kubernetes **pod**).
- It shares the network and filesystem with the main service, but runs as a separate program: written once in any language and upgraded without touching service code.
- Think of a motorcycle sidecar: bolted on and traveling with the bike, yet a separate, swappable component.

**Cost:** Running an extra process per pod consumes more memory and adds a local network hop per request. Placing a networking sidecar next to every service is how you end up with a **service mesh**.

## How They Fit Together

| Pattern              | Role                                                                 |
| -------------------- | -------------------------------------------------------------------- |
| Strangler Fig        | Get out of the monolith one route at a time                          |
| API Composition      | Read across services                                                 |
| Saga                 | Write across services with compensating actions instead of rollbacks |
| Transactional Outbox | Ensure no event is ever lost on a dual write                         |
| CQRS                 | Give reads their own fast, denormalized model                        |
| Event Sourcing       | Keep every state change as the source of truth                       |
| Sidecar              | Offload cross-cutting jobs so each service does one thing            |

## Key Takeaways

1. Splitting code is easy; the hard problems come the day after the split.
2. Each pattern fixes one specific problem and comes with its own price.
3. Each fix tends to expose the next problem, forming a chain across the architecture.
4. The dual write is the mistake almost every team makes first; use a transactional outbox.
5. An outbox gives at-least-once delivery, so design consumers to be idempotent.
6. Sagas trade strict isolation for availability and expose intermediate states.
7. Do not apply these everywhere: know which problem you actually have before paying the cost.
