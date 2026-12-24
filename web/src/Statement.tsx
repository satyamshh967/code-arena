import Markdown from 'react-markdown';

// The title is the only h1, so whatever level a setter uses, the parts come right below it
const levels = { h1: 'h2', h2: 'h2', h3: 'h2', h4: 'h3', h5: 'h3', h6: 'h3' } as const;

export const Statement = ({ children }: { children: string }) => <Markdown components={levels}>{children}</Markdown>;
