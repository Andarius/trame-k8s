import * as webApi from "@trame/web-api";
import { GraphCanvas } from "./GraphCanvas.tsx";
import { GraphSvg } from "./GraphSvg.tsx";

// only the desktop app lists its capabilities; the browser has a DOM to draw SVG in
export default "capabilities" in webApi ? GraphCanvas : GraphSvg;
