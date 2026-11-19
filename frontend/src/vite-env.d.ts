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
    init(options?: { lastLocation?: any; showTextStart?: boolean }): Promise<void>;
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
      setAttribute: (name: string, value: string) => void;
      prev: (distance?: number) => Promise<void>;
      next: (distance?: number) => Promise<void>;
      goTo: (resolved: any) => Promise<void>;
      destroy?: () => void;
    };
    lastLocation?: {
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

declare global {
  namespace JSX {
    interface IntrinsicElements {
      "foliate-view": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}
