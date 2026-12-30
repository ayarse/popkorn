import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { ClaudeAppDemo } from "@/components/landing/claude-app-demo";

const A = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} className="underline" target="_blank" rel="noreferrer">
    {children}
  </a>
);

const COPY_LINK = (
  <li>
    Open the{" "}
    <Link to="/workspace" className="underline">
      workspace
    </Link>
    , choose <strong>Other</strong> in the Copilot panel, and copy your private
    link.
  </li>
);

/** Adding Popkorn to the Claude app, per claude.com/docs/connectors/custom/add-unlisted. */
export function ClaudeAppSteps() {
  return (
    <>
      <ClaudeAppDemo />
      <ol className="list-decimal space-y-1.5 pl-5">
        {COPY_LINK}
        <li>
          In Claude, select <strong>+</strong>, then <strong>Plugins</strong>,
          then <strong>Add or manage plugins</strong>, or{" "}
          <A href="https://claude.ai/customize/connectors">
            open that page directly
          </A>
          .
        </li>
        <li>
          Select <strong>Add</strong>, then{" "}
          <strong>Add custom connector</strong>. Paste the link as the{" "}
          <strong>Server URL</strong> and select <strong>Continue</strong>.
        </li>
        <li>
          If Claude asks, name it Popkorn and choose <strong>No sign-in</strong>
          , then select <strong>Add</strong>.
        </li>
        <li>
          Start a chat and describe the animation. Keep the workspace tab open
          to watch it change.
        </li>
      </ol>
      <p>
        The connector belongs to your Claude account, so it works in the desktop
        app and on the web. Free plans can add one custom connector. On Team and
        Enterprise plans, an Owner adds it.
      </p>
    </>
  );
}

/** Adding Popkorn to ChatGPT, per developers.openai.com/api/docs/guides/developer-mode. */
export function ChatGptSteps() {
  return (
    <>
      <ol className="list-decimal space-y-1.5 pl-5">
        {COPY_LINK}
        <li>
          On the web, open <A href="https://chatgpt.com/plugins">Plugins</A>,
          select the plus button, then <strong>Add custom MCP server</strong>.
        </li>
        <li>
          Name it Popkorn, paste the link as the <strong>Server URL</strong>,
          and set authentication to <strong>No authentication</strong>.
        </li>
        <li>
          Accept the warning, select <strong>Create as a plugin</strong>, and
          install it.
        </li>
        <li>
          In a chat, type <code>@</code>, pick Popkorn, and describe the
          animation. ChatGPT asks before each edit unless you tell it to
          remember your choice.
        </li>
      </ol>
      <p>
        OpenAI's help center lists custom MCP servers for Business, Enterprise
        and Edu workspaces, set up on ChatGPT web.
      </p>
    </>
  );
}
