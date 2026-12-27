import PptxGenJS from "pptxgenjs";
import type { Presentation } from "../../relayd/pipelines/presentationTypes";

// Only the approved text crosses the model boundary. Shape attributes, file
// format, destination and layout are never taken from the model response.
export async function makePresentation(deck: Presentation) {
  const output = new PptxGenJS();
  output.layout = "LAYOUT_WIDE";
  output.title = deck.title;
  output.author = "Relay";
  output.company = "";
  const ink = "112A35", teal = "007761", lime = "BEF48F";
  const common = { margin: 0, fit: "shrink" as const, fontFace: "Aptos", color: ink };
  const cover = output.addSlide();
  cover.background = { color: ink };
  cover.addShape(output.ShapeType.rect, {x: 0.8, y: 1.25, w: 1.45, h: 0.1, fill: {color: lime}});
  cover.addText(deck.title, {
    ...common, x: 0.8, y: 1.75, w: 11.7, h: 4, color: "FFFFFF",
    bold: true, fontSize: deck.title.length > 36 ? 40 : 48,
  });
  deck.pages.forEach(({title, points}, index) => {
    const slide = output.addSlide();
    slide.background = {color: "F9FBFA"};
    slide.addText(title, {
      ...common, x: 0.75, y: 0.36, w: 11.8, h: 1.3, bold: true, fontSize: title.length > 30 ? 29 : 34,
    });
    slide.addShape(output.ShapeType.rect, {x: 0.75, y: 1.85, w: 11.8, h: 0.03, fill: {color: teal}});
    const row = 4.75 / points.length;
    points.forEach((point, i) => {
      const y = 2 + row * i, h = row - 0.05;
      slide.addText(String(i + 1).padStart(2, "0"), {
        ...common, x: 0.75, y, w: 0.7, h, fontSize: 18, color: teal, bold: true,
      });
      slide.addText(point, {
        ...common, x: 1.6, y, w: 10.95, h,
        fontSize: point.length > 60 ? 17 : points.length <= 2 ? 24 : 20,
      });
    });
    slide.addText((index + 2) + " / " + (deck.pages.length + 1), {
      ...common, x: 10.55, y: 6.9, w: 2, h: 0.25, align: "right", fontSize: 12, color: teal,
    });
  });
  const bytes = await output.write({outputType: "uint8array", compression: true});
  if (!(bytes instanceof Uint8Array)) throw Error("PPTX 生成失败");
  return bytes;
}
