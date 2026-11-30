import { describeElement } from "./element";

const html = (markup: string) => {
  document.body.innerHTML = markup;
  return (selector: string) => document.querySelector(selector)!;
};

afterEach(() => {
  document.body.innerHTML = "";
});

describe("describeElement", () => {
  it("names tag, #id, two classes, then data-test or name", () => {
    const $ = html(`
      <button id="pay" class="btn btn-primary wide" data-test="pay-button" name="go">Pay</button>
      <input class="field" name="email" value="someone@example.com" />
      <svg class="icon"><path class="stroke"></path></svg>`);

    expect(describeElement($("#pay"))).toBe(
      "button#pay.btn.btn-primary[data-test=pay-button]",
    );

    expect(describeElement($("input"))).toBe("input.field[name=email]");
    expect(describeElement($("path"))).toBe("svg.icon>path.stroke");
  });

  it("walks up to three ancestors, stopping at one with an id and short of <body>", () => {
    const $ = html(`
      <main><section><div class="row"><ul><li><a class="link">x</a></li></ul></div></section></main>
      <form id="checkout"><div class="actions"><span><b>go</b></span></div></form>`);

    expect(describeElement($("a"))).toBe("div.row>ul>li>a.link");
    expect(describeElement($("b"))).toBe("form#checkout>div.actions>span>b");
    expect(describeElement($("#checkout"))).toBe("form#checkout");
  });

  it("never carries an element's text or an input's value", () => {
    const $ = html(`
      <div class="card"><button class="buy">Pay €100 for jane@example.com</button>
      <input type="password" class="pw" value="hunter2" /><textarea name="note">my secret note</textarea></div>`);

    ($("input") as HTMLInputElement).value = "typed-secret";

    const names = ["button", "input", "textarea"].map((s) =>
      describeElement($(s)),
    );

    expect(names).toEqual([
      "div.card>button.buy",
      "div.card>input.pw",
      "div.card>textarea[name=note]",
    ]);

    for (const secret of [
      "Pay",
      "€",
      "jane",
      "hunter2",
      "typed-secret",
      "secret note",
    ]) {
      expect(names.join(" ")).not.toContain(secret);
    }
  });

  it("stays within 200 characters, dropping ancestors before cutting the element", () => {
    const long = "c".repeat(120);

    const $ = html(
      `<div class="${long}"><button class="${long}">x</button></div>`,
    );

    expect(describeElement($("button"))).toBe(`button.${long}`);

    const $$ = html(`<p class="${"z".repeat(300)}">x</p>`);

    expect(describeElement($$("p"))).toBe(`p.${"z".repeat(198)}`);
  });

  it("names nothing that is not an element in a page", () => {
    const $ = html(`<p>text</p>`);

    expect(describeElement($("p").firstChild)).toBe("");
    expect(describeElement(document.body)).toBe("");
    expect(describeElement(document)).toBe("");
    expect(describeElement(document.createElement("button"))).toBe("");
    expect(describeElement(null)).toBe("");
    expect(describeElement(undefined)).toBe("");
  });
});
