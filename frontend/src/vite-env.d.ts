/// <reference types="vite/client" />

declare module "foliate-js" {
  export function makeBook(file: File | Blob | string): Promise<any>;
  export class FoliateView extends HTMLElement {
    open(file: File | Blob | string): Promise<void>;
    close(): void;
    next(distance?: number): Promise<void>;
    prev(distance?: number): Promise<void>;
    goLeft(): Promise<void>;
    goRight(): Promise<void>;
    goTo(target: string | number | { fraction: number }): Promise<any>;
    goToFraction(fraction: number): Promise<void>;
    getSectionFractions(): number[];
    addAnnotation(annotation: any, remove?: boolean): Promise<any>;
    deleteAnnotation(annotation: any): Promise<any>;
    getCFI(index: number, range?: Range): string;
    search(opts: {
      query: string;
      index?: number;
      matchCase?: boolean;
      matchDiacritics?: boolean;
      matchWholeWords?: boolean;
    }): AsyncGenerator<
      | { progress: number }
      | {
          label: string;
          subitems: Array<{
            cfi: string;
            excerpt: { pre: string; match: string; post: string };
          }>;
        }
      | { cfi: string; excerpt: { pre: string; match: string; post: string } }
      | "done",
      void,
      unknown
    >;
    clearSearch(): void;
    init(options?: { lastLocation?: any; showTextStart?: boolean }): Promise<void>;
    isFixedLayout?: boolean;
    book?: {
      metadata?: {
        title?: string | Record<string, string>;
        author?: string | Record<string, string> | any[];
        language?: string;
        publisher?: string;
        description?: string;
        pubdate?: string;
      };
      toc?: Array<{
        label: string;
        href: string;
        subitems?: any[];
      }>;
      dir?: string;
      sections?: any[];
      getCover?: () => Promise<Blob | null>;
    };
    renderer?: {
      setStyles?: (css: string) => void;
      getAttribute: (name: string) => string | null;
      setAttribute: (name: string, value: string) => void;
      render?: () => void;
      prev: (distance?: number) => Promise<void>;
      next: (distance?: number) => Promise<void>;
      goTo: (resolved: any) => Promise<void>;
      getContents?: () => Array<{ index: number; doc: Document }>;
      destroy?: () => void;
    };
    lastLocation?: {
      index?: number;
      fraction?: number;
      location?: { current: number; total: number };
      tocItem?: { label: string; href: string };
      pageItem?: { label: string };
      cfi?: string;
    };
  }
}

declare module "foliate-js/view.js" {
  export * from "foliate-js";
}

declare module "foliate-js/overlayer.js" {
  export interface OverlayerRect {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  }

  export class Overlayer {
    static highlight(
      rects: OverlayerRect[],
      options?: { color?: string; padding?: number },
    ): SVGGElement;
    static underline(
      rects: OverlayerRect[],
      options?: { color?: string; width?: number; padding?: number; writingMode?: string },
    ): SVGGElement;
    static outline(
      rects: OverlayerRect[],
      options?: { color?: string; width?: number; padding?: number; radius?: number },
    ): SVGGElement;
  }
}

declare global {
  namespace JSX {
    interface IntrinsicElements {
      "foliate-view": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}
