//
//  SafariWebExtensionHandler.swift
//  Shared (Extension)
//
//  Created by Daniel Tillett on 20/12/2026.
//

import SafariServices

class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {

    // CutSpel runs 100% locally inside the browser and does not use native messaging.
    func beginRequest(with context: NSExtensionContext) {
        context.completeRequest(returningItems: [], completionHandler: nil)
    }

}
