import test from "node:test";
import assert from "node:assert/strict";

const { errorHandler } = await import("../src/middleware/errorHandler.js");

function responseRecorder() {
  return {
    headersSent: false,
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

test("schema errors return a migration hint and log safe request-correlated diagnostics", () => {
  const originalError = console.error;
  const logged = [];
  console.error = (...values) => logged.push(values);
  const response = responseRecorder();
  const request = {
    id: "request-test-42",
    method: "POST",
    route: { path: "/conversations/:id/messages" },
  };
  const error = Object.assign(
    new Error("column sender_id missing for customer@example.test"),
    { code: "42703" },
  );

  try {
    errorHandler(error, request, response, () => {});

    assert.equal(response.statusCode, 503);
    assert.equal(response.body.error.code, "DATABASE_SCHEMA_NOT_READY");
    assert.equal(response.body.error.request_id, request.id);
    assert.match(response.body.error.message, /required migration/);
    assert.equal(JSON.stringify(logged).includes("customer@example.test"), false);
    assert.equal(JSON.stringify(logged).includes("sender_id missing"), false);
    assert.equal(logged[0][1].error_code, "42703");
    assert.equal(logged[0][1].request_id, request.id);
  } finally {
    console.error = originalError;
  }
});

test("errors after a response was sent are delegated without writing another response", () => {
  const response = responseRecorder();
  response.headersSent = true;
  const request = {
    id: "request-test-44",
    method: "POST",
    route: { path: "/webhooks/telegram" },
  };
  const error = new Error("late webhook failure");
  let delegatedError = null;

  errorHandler(error, request, response, (receivedError) => {
    delegatedError = receivedError;
  });

  assert.equal(delegatedError, error);
  assert.equal(response.statusCode, null);
  assert.equal(response.body, null);
});

test("unexpected errors return a reference without exposing the internal error message", () => {
  const originalError = console.error;
  console.error = () => {};
  const response = responseRecorder();
  const request = {
    id: "request-test-43",
    method: "POST",
    route: { path: "/conversations/:id/messages" },
  };
  const error = new Error("private customer message content");

  try {
    errorHandler(error, request, response, () => {});

    assert.equal(response.statusCode, 500);
    assert.equal(response.body.error.code, "INTERNAL_ERROR");
    assert.equal(response.body.error.request_id, request.id);
    assert.match(response.body.error.message, /request-test-43/);
    assert.equal(response.body.error.message.includes("private customer"), false);
  } finally {
    console.error = originalError;
  }
});
