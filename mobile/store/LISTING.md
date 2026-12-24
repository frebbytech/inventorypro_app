# Store listings

Copy these texts into Google Play Console and App Store Connect. `SITE` is the address of the website.

## Texts

**Name (30):** Inventory Pro: Stock & Sales

**Short description, Google Play (80):** Sell, scan and count your stock, even without internet.

**Subtitle, App Store (30):** Point of sale for your shop

**Keywords, App Store (100):** pos,stock,shop,receipt,barcode,till,cashier,invoice,store,Ghana,momo,stocktake,retail,supplier

**Description:**

> Inventory Pro helps a shop sell faster and always know what is in stock.
>
> SELL
> • Scan a barcode with the camera or a Bluetooth scanner, or search for the product
> • Take cash, mobile money, bank and cheque payments, and see the change to give
> • Print receipts on network and Bluetooth receipt printers, or share them as a PDF
>
> WORK WITHOUT INTERNET
> • Keep selling when the connection drops. Sales upload when it is back.
> • Or run one shop completely on one phone, without an account
>
> KNOW YOUR STOCK
> • See what is low or sold out, and record deliveries
> • Add many products at once from an Excel or CSV file
>
> RUN THE SHOP
> • Daily sales reports for each cashier and product
> • Customers, suppliers and what you still owe them
> • Different permissions for admins and cashiers, and sign-in codes for safety
>
> To work with several phones and the website you need an Inventory Pro account for your shop.

## Addresses

| Field | Value |
|---|---|
| Privacy policy | `SITE/privacy` |
| Support | `SITE/contact` |
| Delete an account (Google Play) | `SITE/contact` |
| Category | Business |

## Google Play: Data safety

Collected, encrypted while sent, deletion can be requested, never sold, not used for ads.

| Data | Why | Notes |
|---|---|---|
| Name, email address, phone number, address | App functionality, account management | Staff, and the customers and suppliers that the shop enters |
| User IDs | App functionality, account management | |
| Purchase history | App functionality | The shop's own sales, with the customer's name if entered |
| Photos | App functionality | Only photos chosen for a product. Optional. |
| App interactions | Security | A record of sign-ins and important changes |
| Crash logs, diagnostics | App functionality | Personal details are removed |
| Device or other IDs | App functionality | The address for notifications |

Location, contacts, microphone, messages, calendar and payment card details: **not collected**.
Processing by Vercel, Turso, Firebase, Expo and Arkesel is "service provider" use, not sharing.

## App Store: App Privacy

The same data as above. **Linked to the user**, except crash data and diagnostics.
**Used for tracking: No** for everything.

## Review notes

- Give the reviewers an account of a **test store**, never of a real shop, without a sign-in code.
- "Offline" on the first screen also works without an account.
- Bluetooth and the local network are used only for receipt printers and scanners.
- Accounts for the online service are not created in the app.

## Screenshots to make (test store with example products)

1. New sale with three products in the cart
2. Receipt with the print button
3. Today, with sales
4. Inventory with a low stock warning
5. Barcode scanner on a product
6. Daily report

Google Play: 2 to 8 phone screenshots, an icon of 512 × 512 and a feature graphic of 1024 × 500.
App Store: screenshots for a 6.9-inch iPhone, and for a 13-inch iPad because the app supports tablets.

## Before the first submission

- [ ] Google Play and Apple developer accounts, with two-factor sign-in
- [ ] A lawyer has read `SITE/privacy` and `SITE/terms`
- [ ] For iPhone: the app exists in App Store Connect, and its number is in `mobile/eas.json` under
      `submit.production.ios.ascAppId`
- [ ] Printed on a real network printer and a real Bluetooth printer, on Android and iPhone
- [ ] A person who does not know the app installed it, signed in, sold, printed and refunded
