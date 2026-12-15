public import Foundation
public import Testing
public import XCUIAutomation

/**
 Captures stills for App Store screenshots.

 Under `promokit stills`, which sets ``directoryVariable`` (as `TEST_RUNNER_PROMO_STILL_DIRECTORY`),
 each still is written straight to that directory as `<name>.png`. That directory belongs to the
 one run, so simultaneous runs for different apps can't mix up their stills, as they can in
 fastlane snapshot's shared cache. Without it, as on the Mac, where the host exports attachments
 from the result bundle, each still is attached to the current Swift Testing test.

 ```swift
 try PromoStill.capture("0-results-moderate-risk")
 ```
 */
@MainActor
public enum PromoStill {

  /// The environment variable naming the directory stills are written to.
  public static let directoryVariable = "PROMO_STILL_DIRECTORY"

  nonisolated private static let allowedNameCharacters = CharacterSet.alphanumerics.union(
    .init(charactersIn: "._-")
  )

  /**
   Captures a still named `name`.

   - Parameters:
     - name: The still's name, which the storyboard refers to. Letters, digits, dots, hyphens and
       underscores only.
     - element: What to capture: a window on the Mac, say. The whole screen if `nil`.
     - regions: Parts of the still to highlight, each the union of its elements' frames. They
       may lie outside `element`, as an open menu does, and are clipped to the still. They're saved
       beside the still as `<name>.highlights.json`, in the still's pixels, for brand.css to style.
     - timeout: If set, captures again until two captures in a row are identical, so scrollbars
       and animations have come to rest, for at most this long.
     - environment: Where to look for ``directoryVariable``.
     - sourceLocation: Where to attribute the still when it's attached to the test.
   - Throws: ``StillError`` if the name is invalid, the screenshot is empty, the screen doesn't
     settle in time, a region lies wholly off the still, or a file can't be written.
   */
  public static func capture(
    _ name: String,
    of element: XCUIElement? = nil,
    highlighting regions: [[XCUIElement]] = [],
    settlingWithin timeout: Duration? = nil,
    environment: [String: String] = ProcessInfo.processInfo.environment,
    sourceLocation: SourceLocation = #_sourceLocation
  ) throws {
    guard isValid(name: name) else { throw StillError.invalidName(name) }
    let screenshot =
      if let timeout {
        try settledScreenshot(named: name, of: element, within: timeout)
      } else {
        try self.screenshot(named: name, of: element)
      }
    let highlights =
      regions.isEmpty
      ? nil : try Highlights(named: name, regions: regions, in: screenshot, of: element)

    try save(
      screenshot.pngRepresentation,
      as: "png",
      for: name,
      environment: environment,
      sourceLocation: sourceLocation
    )
    if let highlights {
      try save(
        highlights.json(),
        as: Highlights.suffix,
        for: name,
        environment: environment,
        sourceLocation: sourceLocation
      )
    }
  }

  nonisolated static func isValid(name: String) -> Bool {
    !name.isEmpty && !name.hasPrefix(".")
      && name.unicodeScalars.allSatisfy { allowedNameCharacters.contains($0) && $0.isASCII }
  }

  private static func screenshot(named name: String, of element: XCUIElement?) throws
    -> XCUIScreenshot
  {
    let screenshot = element?.screenshot() ?? XCUIScreen.main.screenshot()
    guard !screenshot.pngRepresentation.isEmpty else { throw StillError.emptyScreenshot(name) }
    return screenshot
  }

  private static func settledScreenshot(
    named name: String,
    of element: XCUIElement?,
    within timeout: Duration
  ) throws -> XCUIScreenshot {
    let clock = ContinuousClock()
    let deadline = clock.now + timeout
    var previous = try screenshot(named: name, of: element)
    repeat {
      let current = try screenshot(named: name, of: element)
      if current.pngRepresentation == previous.pngRepresentation { return current }
      previous = current
    } while clock.now < deadline
    throw StillError.didNotSettle(name, timeout)
  }

  /**
   Writes `data` to `<name>.<suffix>` in the still directory or, without one, attaches it to the
   current test under that file name, which `promokit` exports it as.
   */
  static func save(
    _ data: Data,
    as suffix: String,
    for name: String,
    environment: [String: String],
    sourceLocation: SourceLocation
  ) throws {
    let file = "\(name).\(suffix)"
    if let directory = environment[directoryVariable] {
      try write(data, to: file, for: name, in: directory)
    } else {
      Attachment.record(data, named: file, sourceLocation: sourceLocation)
    }
  }

  private static func write(_ data: Data, to file: String, for name: String, in directory: String)
    throws
  {
    do {
      try data.write(
        to: URL(filePath: directory, directoryHint: .isDirectory).appending(path: file),
        options: .atomic
      )
    } catch {
      throw StillError.couldNotWrite(name, error)
    }
  }
}
