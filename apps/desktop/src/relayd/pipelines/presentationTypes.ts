export interface Page {
  title: string;
  points: string[];
}

export interface Presentation {
  title: string;
  pages: Page[];
}
