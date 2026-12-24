import Link from "next/link";
import LegalLayout from "@/components/legal/LegalLayout";

export const metadata = {
  title: "Terms of Service",
  description: "The rules for using the Inventory Pro website, phone app and desktop app.",
};

export default function TermsPage() {
  return (
    <LegalLayout
      title="Terms of Service"
      description="The rules for using Inventory Pro, in plain words."
      lastUpdated="24 December 2026"
    >
      <section className="space-y-6">
        <div>
          <h2 className="text-xl font-semibold">1. The agreement</h2>
          <p>
            These terms are between Frebbytech Solutions, which makes Inventory Pro, and the
            business that uses it. If you use Inventory Pro for a business, you confirm that you may
            accept these terms for it.
          </p>
        </div>
        <div>
          <h2 className="text-xl font-semibold">2. Accounts</h2>
          <p>
            Give each member of staff their own account and keep passwords secret. The business is
            responsible for what its staff do in Inventory Pro. Tell us quickly if you think that
            somebody else has used an account.
          </p>
        </div>
        <div>
          <h2 className="text-xl font-semibold">3. Your records</h2>
          <p>
            Your records belong to you. We use them only to run the service, as the{" "}
            <Link href="/privacy">privacy policy</Link> says. You are responsible for having the
            right to record the details of your customers, staff and suppliers.
          </p>
        </div>
        <div>
          <h2 className="text-xl font-semibold">4. Fair use</h2>
          <p>You may not:</p>
          <ul className="list-disc list-inside space-y-1">
            <li>use Inventory Pro for anything illegal</li>
            <li>try to reach the records of another business</li>
            <li>disturb the service or go around its security</li>
            <li>send unwanted messages to people by email or SMS</li>
          </ul>
        </div>
        <div>
          <h2 className="text-xl font-semibold">5. Taxes and receipts</h2>
          <p>
            Inventory Pro calculates with the prices and tax rates that you enter. Check that they
            are right. You remain responsible for your tax returns and for any receipts that the law
            requires.
          </p>
        </div>
        <div>
          <h2 className="text-xl font-semibold">6. Offline use and backups</h2>
          <p>
            A phone in Offline mode and the desktop app keep the records only on that device. The
            desktop app makes a daily copy on the same computer. Keep your own copy somewhere else,
            because we cannot recover these records for you.
          </p>
          <p>
            Sales made on a signed-in phone without internet reach your shop only after the phone is
            online again. Do not remove the app before then.
          </p>
        </div>
        <div>
          <h2 className="text-xl font-semibold">7. Changes and interruptions</h2>
          <p>
            We work to keep Inventory Pro available, but we cannot promise that it never stops or
            has no errors. We may change it, and we tell you in advance about changes that take away
            something important.
          </p>
        </div>
        <div>
          <h2 className="text-xl font-semibold">8. Ending</h2>
          <p>
            You can stop using Inventory Pro at any time and ask for your records to be deleted
            through our <Link href="/contact">contact page</Link>. We may close an account that
            breaks these terms. Unless there is a danger to others, we warn you first and give you
            time to take a copy of your records.
          </p>
        </div>
        <div>
          <h2 className="text-xl font-semibold">9. Responsibility</h2>
          <p>
            As far as the law allows, we are not responsible for lost profit or other indirect loss
            from using Inventory Pro. Nothing in these terms takes away rights that the law gives
            you.
          </p>
        </div>
        <div>
          <h2 className="text-xl font-semibold">10. Law and changes to these terms</h2>
          <p>
            The law of Ghana applies. When we change these terms we put a new date at the top and
            tell shop admins about important changes before they apply.
          </p>
        </div>
      </section>
    </LegalLayout>
  );
}
