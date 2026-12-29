import { describe, expect, it } from "vitest";
import { htmlToText } from "../../../core/tools/html.js";

describe("htmlToText", () => {
  it("keeps the article and drops menus", () => {
    const article = "Real content. ".repeat(20).trim();
    const page = `<head><title>T</title></head><nav><ul><li>Menu</li></ul></nav>
      <main><header><h1>Title</h1><ul><li>Share</li></ul></header><nav><div><nav>Inner</nav></div></nav><p>${article}</p></main><footer>Legal</footer>`;
    expect(htmlToText(page)).toBe(`# Title\n\n${article}`);
  });

  it("falls back to the whole page if the article is nearly empty", () => {
    expect(htmlToText(`<main></main><p>${"Text ".repeat(60)}</p>`)).toContain("Text Text");
  });

  it("keeps code exactly as written", () => {
    const html = '<p>Run:</p><pre class="x"><code><span>if</span> a &lt; b:\n    print("x  y")\n</code></pre><p>Then <code>ls</code>.</p>';
    expect(htmlToText(html)).toBe('Run:\n\n```\nif a < b:\n    print("x  y")\n```\n\nThen `ls`.');
  });

  it("puts table rows and list items on one line each", () => {
    const html = "<table><tr><th>Command</th><th>Use</th></tr>\n<tr><td><p><code><span>ls</span></code></p></td>\n<td>List <b>files</b></td></tr></table><ul><li><p>One</p></li>\n<li>Two</li></ul>";
    expect(htmlToText(html)).toBe("Command | Use\n`ls` | List files\n- One\n- Two");
  });

  it("uses the page title when there is no heading", () => {
    expect(htmlToText("<title>A &amp; B</title><p>Hi</p>")).toBe("# A & B\n\nHi");
  });

  it("copes with broken and hostile pages quickly", () => {
    const started = Date.now();
    for (const piece of ["<nav>", "<nav", "<tr><td>", "<header>", "<main>", "<pre>", "<script>", "<!--", "<a ", "<li>", " \n", "&a"]) {
      htmlToText(piece.repeat(50_000));
      htmlToText(`${piece.repeat(50_000)}>`);
    }
    expect(htmlToText("\u00000\u0000<p>ok")).toBe("0\n\nok");
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
