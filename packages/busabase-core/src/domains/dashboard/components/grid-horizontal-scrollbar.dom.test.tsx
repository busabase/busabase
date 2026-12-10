// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { GridHorizontalScrollbar } from "./grid-horizontal-scrollbar";

let resize: ResizeObserverCallback;
class Observer {
  constructor(callback: ResizeObserverCallback) {
    resize = callback;
  }
  observe() {}
  disconnect() {}
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("mirrors scrolling in both directions and hides when columns fit after resize", () => {
  vi.stubGlobal("ResizeObserver", Observer);
  const source = document.createElement("div");
  const grid = document.createElement("div");
  grid.dataset.testid = "base-records-grid";
  source.appendChild(grid);
  let contentWidth = 1200;
  let viewportWidth = 400;
  Object.defineProperties(source, {
    scrollWidth: { get: () => contentWidth },
    clientWidth: { get: () => viewportWidth },
  });
  const sourceRef = createRef<HTMLDivElement>();
  sourceRef.current = source;
  render(
    <CoreI18nProvider locale="en">
      <GridHorizontalScrollbar sourceRef={sourceRef} sourceId="grid" layoutKey="wide" />
    </CoreI18nProvider>,
  );
  const track = screen.getByTestId("grid-horizontal-scrollbar");
  expect(track.classList.contains("hidden")).toBe(false);
  expect(track.getAttribute("aria-valuemax")).toBe("800");
  source.scrollLeft = 250;
  fireEvent.scroll(source);
  expect(track.getAttribute("aria-valuenow")).toBe("250");
  fireEvent.keyDown(track, { key: "End" });
  expect(source.scrollLeft).toBe(800);
  fireEvent.keyDown(track, { key: "Home" });
  expect(source.scrollLeft).toBe(0);
  viewportWidth = 1200;
  act(() => resize([], {} as ResizeObserver));
  expect(track.classList.contains("hidden")).toBe(true);
  contentWidth = 1600;
  act(() => resize([], {} as ResizeObserver));
  expect(track.classList.contains("hidden")).toBe(false);
  expect(track.getAttribute("aria-valuemax")).toBe("400");
});

it("stops dragging when pointer capture is lost", () => {
  vi.stubGlobal("ResizeObserver", Observer);
  vi.stubGlobal("PointerEvent", MouseEvent);
  const source = document.createElement("div");
  Object.defineProperties(source, {
    scrollWidth: { value: 1200 },
    clientWidth: { value: 400 },
  });
  const sourceRef = createRef<HTMLDivElement>();
  sourceRef.current = source;
  render(
    <CoreI18nProvider locale="en">
      <GridHorizontalScrollbar sourceRef={sourceRef} sourceId="grid" layoutKey="wide" />
    </CoreI18nProvider>,
  );
  const track = screen.getByTestId("grid-horizontal-scrollbar");
  track.setPointerCapture = vi.fn();
  fireEvent.pointerDown(track, { button: 0, clientX: 40 });
  fireEvent.pointerMove(track, { clientX: 160 });
  const beforeLoss = source.scrollLeft;
  expect(beforeLoss).toBeGreaterThan(0);
  fireEvent.lostPointerCapture(track);
  fireEvent.pointerMove(track, { clientX: 300 });
  expect(source.scrollLeft).toBe(beforeLoss);
});

it("maps a compact thumb across the full track on a wide table", () => {
  vi.stubGlobal("ResizeObserver", Observer);
  vi.stubGlobal("PointerEvent", MouseEvent);
  const source = document.createElement("div");
  Object.defineProperties(source, {
    scrollWidth: { value: 2000 },
    clientWidth: { value: 1000 },
  });
  const sourceRef = createRef<HTMLDivElement>();
  sourceRef.current = source;
  render(
    <CoreI18nProvider locale="en">
      <GridHorizontalScrollbar sourceRef={sourceRef} sourceId="grid" layoutKey="wide" />
    </CoreI18nProvider>,
  );
  const track = screen.getByTestId("grid-horizontal-scrollbar");
  const thumb = screen.getByTestId("grid-horizontal-scrollbar-thumb");
  expect(thumb.style.width).toBe("160px");
  track.setPointerCapture = vi.fn();
  fireEvent.pointerDown(track, { button: 0, clientX: 80 });
  fireEvent.pointerMove(track, { clientX: 920 });
  expect(source.scrollLeft).toBe(1000);
  expect(thumb.style.left).toBe("840px");
});
