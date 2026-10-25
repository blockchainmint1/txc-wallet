import { createFileRoute } from "@tanstack/react-router";
import { InfoPage } from "@/components/site/InfoPage";

export const Route = createFileRoute("/privacy")({
  head: () => ({
    meta: [
      { title: "Privacy — TEXITcoin Wallet" },
      {
        name: "description",
        content:
          "What the TEXITcoin browser wallet stores on your device, what it sends out, and how to erase it.",
      },
      { property: "og:title", content: "Privacy — TEXITcoin Wallet" },
      {
        property: "og:description",
        content:
          "What the TEXITcoin browser wallet stores on your device, what it sends out, and how to erase it.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "twitter:title", content: "Privacy — TEXITcoin Wallet" },
      {
        name: "twitter:description",
        content:
          "What the TEXITcoin browser wallet stores on your device, what it sends out, and how to erase it.",
      },
    ],
  }),
  component: Privacy,
});

function Privacy() {
  return (
    <InfoPage title="Privacy" updated="October 25, 2026">
      <p>
        <span className="font-semibold">Short version:</span> the wallet has no account, collects no
        personal information, and keeps your keys on your device. It only asks the blockchain
        network for the balances and history it shows you.
      </p>

      <h2>What stays on your device</h2>
      <ul>
        <li>
          Your encrypted vault: your recovery words and private keys, locked behind your password.
          The password itself is never stored.
        </li>
        <li>
          Wallet and address names you type in, and your watch-only list. These are stored
          unencrypted on your device so the wallet can show them instantly — anyone with access to
          your device can read them.
        </li>
        <li>
          Your last seen balances, so the screen isn&apos;t blank while the network answers.
        </li>
      </ul>

      <h2>What leaves your device</h2>
      <ul>
        <li>
          The addresses you use are queried against the TEXITcoin blockchain indexer so the wallet
          can show balances, history, and unspent coins, and so it can broadcast your signed
          transactions. That is the minimum needed to show you a balance.
        </li>
        <li>
          Signed transactions are broadcast to the network. Once broadcast, they are public and
          permanent — that is how a blockchain works.
        </li>
        <li>
          A price lookup asks a market-data service for the current TEXITcoin price. That request
          carries no address and no wallet information.
        </li>
      </ul>

      <h2>What we never do</h2>
      <ul>
        <li>No sign-up, no email, no name, no phone number.</li>
        <li>No advertising trackers and no sale of data — there is no personal data to sell.</li>
        <li>
          We never ask for your recovery words or password, and no honest support message will ever
          ask for them either.
        </li>
      </ul>

      <h2>Erasing your data</h2>
      <p>
        Clear the site&apos;s data (or uninstall the installed app) and everything the wallet stored
        on that device is gone. Make sure your recovery words are backed up somewhere else first —
        without them, the funds on that device cannot be recovered.
      </p>

      <h2>Hosting</h2>
      <p>
        The wallet is served by a hosting provider, which may keep standard technical logs such as
        request timestamps and IP addresses for the pages it serves. Those logs are not tied to your
        wallet contents, because the wallet never sends your keys or your address list to the
        website itself.
      </p>

      <h2>Questions</h2>
      <p>
        Reach us through{" "}
        <a href="https://honest.money" className="underline">
          honest.money
        </a>
        .
      </p>
    </InfoPage>
  );
}
