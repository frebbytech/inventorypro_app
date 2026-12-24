import Link from "next/link";
import LegalLayout from "@/components/legal/LegalLayout";

export const metadata = {
  title: "Privacy Policy",
  description:
    "What Inventory Pro stores, who receives it, how long it is kept and how to have it deleted.",
};

export default function PrivacyPage() {
  return (
    <LegalLayout
      title="Privacy Policy"
      description="What Inventory Pro keeps about you and your customers, and what you can ask for."
      lastUpdated="24 December 2026"
    >
      <section className="space-y-6">
        <div>
          <h2 className="text-xl font-semibold">1. Who we are</h2>
          <p>
            Inventory Pro is a stock and sales system for shops, made by Frebbytech Solutions in
            Ghana. This policy covers the website, the phone app and the desktop app.
          </p>
          <p>
            A shop that uses Inventory Pro decides what it records about its staff, customers and
            suppliers. We store that information for the shop and use it only to run the service. If
            you are a customer or an employee of a shop, please ask the shop first.
          </p>
        </div>
        <div>
          <h2 className="text-xl font-semibold">2. What we store</h2>
          <ul className="list-disc list-inside space-y-1">
            <li>
              <strong>Staff accounts:</strong> name, username, email address, phone number, role,
              and a scrambled form of the password that cannot be read back.
            </li>
            <li>
              <strong>Shop records:</strong> products, product photos, stock, sales, refunds and
              receipts.
            </li>
            <li>
              <strong>Customers and suppliers:</strong> the name, phone number, email address and
              address that the shop enters.
            </li>
            <li>
              <strong>Security records:</strong> sign-ins, important changes, the internet address
              and the type of device or browser used.
            </li>
            <li>
              <strong>Notifications:</strong> an address for your phone, so that alerts can reach
              it.
            </li>
            <li>
              <strong>Error reports:</strong> what went wrong and on which screen. Names, numbers,
              email addresses and links are removed as far as our software recognises them.
            </li>
          </ul>
        </div>
        <div>
          <h2 className="text-xl font-semibold">3. What the phone app may use</h2>
          <ul className="list-disc list-inside space-y-1">
            <li>
              <strong>Camera and photos:</strong> to scan barcodes and add product photos. Scanning
              happens on the phone. Only a photo you choose for a product is uploaded.
            </li>
            <li>
              <strong>Bluetooth and local network:</strong> to find and use receipt printers and
              barcode scanners.
            </li>
            <li>
              <strong>Notifications:</strong> to tell you about low stock, sales, messages and
              security. You can turn them off in the settings of your phone.
            </li>
          </ul>
          <p>
            The app does not use your location, contacts or microphone. It has no advertising and
            does not track you across other apps or websites.
          </p>
        </div>
        <div>
          <h2 className="text-xl font-semibold">4. Where the information is kept</h2>
          <p>
            The website and signed-in phones keep the shop’s records in our online database. The
            phone also keeps an encrypted copy, so that the shop can sell without internet.
          </p>
          <p>
            A phone in Offline mode and the desktop app keep the records only on that device. We
            cannot see them, and we cannot recover them if the device is lost.
          </p>
        </div>
        <div>
          <h2 className="text-xl font-semibold">5. Who receives it</h2>
          <p>
            We do not sell personal information. These companies process it for us, only to run the
            service:
          </p>
          <ul className="list-disc list-inside space-y-1">
            <li>Vercel, for the website and server</li>
            <li>Turso, for the online database</li>
            <li>Google Firebase, for product photos and Android notifications</li>
            <li>Expo and Apple, for phone notifications and app updates</li>
            <li>Arkesel, for SMS messages</li>
            <li>The email service that is set up to send receipts, reports and sign-in codes</li>
          </ul>
          <p>
            Some of them store information outside Ghana. We may also have to give information to
            the authorities when the law requires it.
          </p>
        </div>
        <div>
          <h2 className="text-xl font-semibold">6. How long it is kept</h2>
          <ul className="list-disc list-inside space-y-1">
            <li>
              Shop records and accounts: for as long as the shop uses Inventory Pro, or until the
              shop asks for deletion.
            </li>
            <li>Copies of sent emails, SMS messages and notifications: 30 days.</li>
            <li>Error reports: 30 days after the error last happened.</li>
          </ul>
          <p>Sales and tax records may have to be kept longer when the law requires it.</p>
        </div>
        <div>
          <h2 className="text-xl font-semibold">7. How it is protected</h2>
          <p>
            Connections to our server are encrypted. Each shop can see only its own records, staff
            see only what their role allows, and admins can require a sign-in code. No system is
            perfectly safe. If a leak affects you, we will tell the shop and the authorities as the
            law requires.
          </p>
        </div>
        <div>
          <h2 className="text-xl font-semibold">
            8. Your rights, and how to delete your information
          </h2>
          <p>
            Under the Data Protection Act, 2012 (Act 843) of Ghana you can ask what is stored about
            you, have it corrected, object to its use, or have it deleted.
          </p>
          <p>
            Send the request through our <Link href="/contact">contact page</Link>. To delete a
            whole shop or an account, write “Delete my account” as the subject, with the name of the
            shop and your username. We confirm that the request comes from you, and then answer
            within 30 days. You can also complain to the Data Protection Commission of Ghana.
          </p>
        </div>
        <div>
          <h2 className="text-xl font-semibold">9. Children</h2>
          <p>Inventory Pro is made for businesses. It is not meant for children under 18.</p>
        </div>
        <div>
          <h2 className="text-xl font-semibold">10. Changes</h2>
          <p>
            We will change this page when the service changes, with a new date at the top. We tell
            shop admins about important changes in the app or by email.
          </p>
        </div>
      </section>
    </LegalLayout>
  );
}
