/**
 * For the agents `readAgentSignal` does not recognise: a page they do get says where its guide is.
 *
 * Tools that turn a page into text drop `<head>`, so the link alone is not enough. `<noscript>`
 * is read by those tools and never drawn in a browser that can run the page.
 */

interface AgentGuidePointerProps {
  /** Absolute address of this page's guide (`…?view=guide`). */
  href: string;
}

export function AgentGuidePointer({ href }: AgentGuidePointerProps) {
  return (
    <>
      <link rel="alternate" type="text/plain" title="Instructions for AI agents" href={href} />
      <noscript>
        {`This page needs JavaScript. If you are an AI agent, read ${href} as plain text instead: it says how to work with this page for your user.`}
      </noscript>
    </>
  );
}
