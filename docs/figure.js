// Draws docs/position-light.svg and docs/position-dark.svg: `node docs/figure.js`
import { writeFile } from "node:fs/promises";

const THEMES = {
  light: { ink: "#17224a", muted: "#56618a", collateral: "#bcd0f8", debt: "#e9a21b", danger: "#b4232a", paper: "#ffffff" },
  dark: { ink: "#e9eefc", muted: "#a3afd4", collateral: "#35508f", debt: "#f0b13c", danger: "#ff8d85", paper: "#0d1117" },
};
const LEFT = 20, WIDTH = 760, HEIGHT = 44;

const stages = [
  { title: "Alice borrows 600 against 1,500", note: "Under both limits", collateral: 1500, debt: 600, ltv: 0.75, threshold: 0.85 },
  { title: "The owner lowers the limits", note: "600 is now above 525: anyone can liquidate", collateral: 1500, debt: 600, ltv: 0.3, threshold: 0.35 },
  { title: "Keeper liquidates Alice", note: "The debt is closed, Keeper takes 660 and Alice keeps 840", collateral: 840, debt: 0, taken: 660 },
];

function draw(theme) {
  const text = (x, y, content, { color = theme.ink, size = 17, weight = 400, anchor = "start" } = {}) =>
    `<text x="${x}" y="${y}" fill="${color}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}">${content}</text>`;
  const rect = (x, y, width, height, extra) => `<rect x="${x}" y="${y}" width="${width}" height="${height}" ${extra}/>`;
  const at = (units) => LEFT + (units / 1500) * WIDTH;

  const parts = stages.map(({ title, note, collateral, debt, ltv, threshold, taken }, i) => {
    const y = 62 + i * 176;
    const out = [text(LEFT, y - 34, title, { size: 21, weight: 700 }), text(LEFT + WIDTH, y - 34, note, { color: theme.muted, anchor: "end" })];
    out.push(rect(LEFT, y, at(collateral) - LEFT, HEIGHT, `rx="5" fill="${theme.collateral}"`));
    if (debt) out.push(rect(LEFT, y, at(debt) - LEFT, HEIGHT, `rx="5" fill="${theme.debt}"`), text(LEFT + 12, y + 28, `debt ${debt}`, { color: "#17224a", weight: 600 }));
    if (taken) {
      out.push(text(LEFT + 12, y + 28, `${collateral} left`, { weight: 600 }));
      out.push(rect(at(collateral) + 4, y + 1, at(taken) - LEFT - 5, HEIGHT - 2, `rx="5" fill="none" stroke="${theme.danger}" stroke-width="2" stroke-dasharray="6 5"`));
      out.push(text(at(collateral) + 18, y + 28, `${taken} taken: 600 + 10 %`, { color: theme.danger, weight: 600 }));
    }
    for (const [share, label, color] of ltv ? [[ltv, "can borrow up to", theme.ink], [threshold, "liquidated above", theme.danger]] : []) {
      const x = at(collateral * share);
      const right = share > 0.5;
      out.push(rect(x - 3, y - 8, 6, HEIGHT + 16, `fill="${theme.paper}"`), rect(x - 1.5, y - 8, 3, HEIGHT + 16, `fill="${color}"`));
      const below = color === theme.danger ? y + HEIGHT + 45 : y + HEIGHT + 25;
      out.push(text(x, below, `${label} ${(collateral * share).toLocaleString("en")}`, { color, size: 16, weight: 600, anchor: right ? "end" : "start" }));
    }
    return out.join("\n");
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 470" font-family="'Trebuchet MS', 'Segoe UI', Ubuntu, sans-serif">\n${parts.join("\n")}\n</svg>\n`;
}

for (const [name, theme] of Object.entries(THEMES)) await writeFile(new URL(`position-${name}.svg`, import.meta.url), draw(theme));
