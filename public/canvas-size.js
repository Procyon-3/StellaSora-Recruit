// Both renderers fill the viewport. Budget the backing buffer by area to preserve its aspect ratio.
const coarseRecruitPointer = matchMedia("(pointer: coarse)");

function resizeRecruitCanvas(canvas) {
  const width = canvas.clientWidth, height = canvas.clientHeight;
  const pixelBudget = coarseRecruitPointer.matches ? 2048 * 1280 : 2560 * 1440;
  const scale = Math.min(devicePixelRatio || 1, Math.sqrt(pixelBudget / Math.max(1, width * height)));
  const pixelWidth = Math.max(1, Math.floor(width * scale));
  const pixelHeight = Math.max(1, Math.floor(height * scale));
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
}
