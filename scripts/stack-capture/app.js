// Errors thrown by real engines, for the stack parser's fixtures. Loaded by
// Chrome and Firefox from a local page, and by JavaScriptCore's shell (the
// engine Safari runs) as a script; see ../capture-stacks.mjs.
var cases = {};

function record(name, e) {
  cases[name] = { cls: e.name, msg: e.message, stack: e.stack };
}

function run(name, fn) {
  try {
    fn();
  } catch (e) {
    record(name, e);
  }
}

class OrderView {
  render(order) {
    return order.customer.id;
  }
}

function renderOrder(order) {
  return new OrderView().render(order);
}

function loadOrder() {
  return renderOrder({});
}

run("type-error", function () {
  loadOrder();
});

run("anonymous-callback", function () {
  [1].map(function () {
    return null.x;
  });
});

run("eval", function () {
  eval("(function evaluated() { throw new Error('from eval'); })()");
});

run("arrow", () => {
  const fail = () => {
    throw new RangeError("out of range");
  };
  fail();
});

async function asyncFailure() {
  await null;
  throw new Error("async failure");
}

function done() {
  var payload = JSON.stringify({
    ua: typeof navigator === "object" ? navigator.userAgent : "jsc",
    cases: cases,
  });
  if (typeof fetch === "function" && typeof location === "object") {
    fetch("/report", { method: "POST", body: payload });
  } else {
    print(payload);
  }
}

asyncFailure().then(done, function (e) {
  record("async", e);
  done();
});
