# 🛡️ BugShield: Enterprise Automated Bug Remediation Platform

BugShield is a resilient, event-driven, multi-tenant automated codebase healing engine. It transforms raw, buggy source code and compiler/test error logs into verified production patches using an asynchronous microservices pipeline with advanced generative AI.

This platform is structured into two main layers:
*   **`/backend`**: Node.js & TypeScript API implementing Hexagonal Architecture, BullMQ (Redis) workers, and self-correcting agent reflection.
*   **`/frontend`**: React 19 + Tailwind CSS v4 dashboard providing visual pipeline step traces, real-time job execution queue monitors, and interactive git diff utilities.

---

## 🏗️ Core Architecture & Design Patterns

BugShield is built around decoupling business logic from target compilers, runtimes, and LLM APIs.

```
                  ┌──────────────────────────────────────────┐
                  │          Ingestion Controller            │
                  └────────────────────┬─────────────────────┘
                                       │ (Job Ingested)
                                       ▼
                  ┌──────────────────────────────────────────┐
                  │       Distributed Queue (BullMQ)         │
                  └────────────────────┬─────────────────────┘
                                       │ (Async Dispatch)
                                       ▼
                  ┌──────────────────────────────────────────┐
                  │    Pipes & Filters Execution Pipeline    │
                  └────────────────────┬─────────────────────┘
                                       │
      ┌───────────────┬────────────────┼───────────────┬───────────────┐
      ▼               ▼                ▼               ▼               ▼
┌───────────┐   ┌───────────┐    ┌───────────┐   ┌───────────┐   ┌───────────┐
│  Ingest   │ ➔ │ Sanitize  │ ➔  │ AST Parse │ ➔ │ LLM Patch │ ➔ │  Sandbox  │ ➔ [Ship]
└───────────┘   └───────────┘    └─────┬─────┘   └─────▲─────┘   └─────┬─────┘
                                       │ (Syntax       │               │
                                       │  Error)       │               │ (Test Failures)
                                       ▼               └───────────────┘
                                   [Early Exit]          Self-Correction
                                  (Cost Savings)          Feedback Loop
```

### 1. Strategy Pattern (Vendor & Language Agnosticism)
*   **LLM Strategy**: Decouples API calls behind an `LLMStrategy` interface. You can seamlessly switch between `GeminiStrategy`, `OpenAIStrategy`, or `LlamaStrategy`.
*   **Analysis Strategy**: Decouples language checking logic. The system identifies code target configurations and matches compilation tests.

### 2. Pipes & Filters Pattern (Sequential Isolation)
Code remediation flows through a sequence of self-contained filters. If code fails a filter early (such as AST/Syntax checks), the pipeline terminates immediately, saving costly LLM token expenses:
$$\text{Ingest} \longrightarrow \text{Sanitize} \longrightarrow \text{AST Parse} \longrightarrow \text{LLM Patch} \longrightarrow \text{Sandbox Validate} \longrightarrow \text{Ship}$$

### 3. Factory Pattern (Dynamic Sandbox Allocation)
Runtimes are provisioned on-demand. When the worker detects a Python script, it allocates a `PythonSandbox`; for JavaScript/TypeScript, it provisions a `NodeSandbox`. Runtimes support isolated subprocess execution and sandbox mocks.

### 4. Self-Correction Feedback Loop (Self-Healing Core)
If applied fixes fail validation checks inside the Sandbox, the Orchestrator captures compiler/test logs, appends them to the historical prompts context, and triggers a reflection cycle back to the LLM. It repeats up to $3$ iterations before flagging a failure.

---

## ⚡ Tech Stack Selection

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **API / Orchestration** | Node.js + Express + TypeScript | Lightweight, strict types, fast asynchronous event mapping. |
| **Distributed Message Queue** | Redis + BullMQ | Handles high-frequency incoming jobs asynchronously in a background worker. |
| **Real-Time Gateway** | Socket.io | Streams step status and validation console logs directly to the dashboard. |
| **Frontend UI** | React 19 + Tailwind CSS v4 + Vite | High-performance SPA with modern styling and sub-millisecond compile times. |
| **Sandboxes** | Isolated OS Process / Mock | Ephemeral, isolated runtimes compiling code and checking unit tests. |

---

## 🚀 Getting Started

### Prerequisites
*   [Node.js](https://nodejs.org/) (v18+)
*   [Redis Server](https://redis.io/) (Optional - the application will automatically fall back to an in-memory queue worker loop if Redis is not running locally).

### Installation & Run

1.  **Clone the Repository**:
    ```bash
    git clone https://github.com/ImethRJ/Mock-Bug-Fixer.git
    cd Mock-Bug-Fixer
    ```

2.  **Run Backend Server**:
    ```bash
    cd backend
    npm install
    npm run dev
    ```
    *Starts the Express server on **port 4000**.*

3.  **Run Frontend Dashboard**:
    ```bash
    cd ../frontend
    npm install --legacy-peer-deps
    npm run dev
    ```
    *Launches the Vite React app on **port 3000**.*

4.  **Open Dashboard**:
    Go to **[http://localhost:3000](http://localhost:3000)** in your browser.

---

## ⚙️ Configuration (.env)

Modify config parameters inside [/backend/.env](file:///c:/Users/imeth/Desktop/Bug%20Fixer/backend/.env):
*   `PORT=4000`: Backend server port.
*   `REDIS_HOST`/`REDIS_PORT`: Local redis connection parameters.
*   `GEMINI_API_KEY`: Provide your Google AI Studio API Key to enable real Gemini 2.5 Flash fixing. Leave it empty to run using the high-fidelity Mock Strategy presets.

---

## 🛡️ License
Distributed under the MIT License. See `LICENSE` for more information.
