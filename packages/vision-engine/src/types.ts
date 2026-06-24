export interface UIElement {
  type: string;
  text: string;
  boundingBox: { x: number; y: number; width: number; height: number };
}

export interface VisualContext {
  activeApp: string;
  windowTitle: string;
  visibleText: string[];
  uiElements: UIElement[];
  timestamp: number;
}

export interface CaptureConfig {
  captureInterval: number;
  includeText: boolean;
  includeUIElements: boolean;
}