export type TextWalker = <T>(
  tree: Document | Range | DocumentFragment,
  matcher: (
    strings: string[],
    makeRange: (
      startIndex: number,
      startOffset: number,
      endIndex: number,
      endOffset: number,
    ) => Range,
  ) => Iterable<T>,
  filter?: (node: Node) => number,
  nodeText?: (node: Node) => string,
) => Generator<T>

export const textWalker: TextWalker
export function speechNodeText(node: Node): string
