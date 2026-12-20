export function fitPanel(x: number, y: number, width: number, height: number, panelWidth: number, panelHeight: number) {
  return {
    left: Math.max(0, Math.min(x, width - panelWidth)),
    top: Math.max(0, Math.min(y, height - panelHeight)),
  };
}
