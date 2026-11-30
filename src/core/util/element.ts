/**
 * An element as click breadcrumbs and Web Vitals attribution name it: its
 * tag, `#id`, up to two classes, then `[data-test=…]` or `[name=…]`, under
 * up to three ancestors and joined by `>` - `form#checkout>button.btn.pay`.
 * The walk stops at the first element with an id (it names the place on
 * its own), short of `<body>` and `<html>`, and where a longer chain would
 * pass 200 characters; "" for anything that is not an element in a page.
 *
 * Only those attributes are read: never an element's text or an input's
 * value, which is where what the user typed and saw lives.
 */
export function describeElement(node: Node | null | undefined): string {
  let out = "";

  // An element with no grandparent is <html> or <body> (or detached).
  for (
    let i = 0;
    i < 4 && node?.nodeType == 1 && node.parentElement?.parentElement;
    i++
  ) {
    const el = node as Element;
    const test = el.getAttribute("data-test");
    const name = el.getAttribute("name");
    let part = el.tagName.toLowerCase() + (el.id ? "#" + el.id : "");

    for (const c of Array.from(el.classList || []).slice(0, 2)) part += "." + c;
    part += test ? `[data-test=${test}]` : name ? `[name=${name}]` : "";
    if (out && part.length + out.length >= 200) break;
    out = out ? part + ">" + out : part;
    if (el.id) break;
    node = el.parentElement;
  }

  return out.slice(0, 200);
}
