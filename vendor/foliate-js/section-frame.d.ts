export function loadSectionFrame(
  frame: HTMLIFrameElement,
  src: string,
  options?: { parent?: HTMLElement; signal?: AbortSignal },
): Promise<Document>
