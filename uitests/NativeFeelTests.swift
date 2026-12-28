import XCTest

final class NativeFeelTests: XCTestCase {
  let app = XCUIApplication()
  var out: String { ProcessInfo.processInfo.environment["NF_OUT"] ?? "/tmp/nf-out" }

  func drag(_ p: [[Double]]) { var e: NSError?; XCTAssertTrue(DZDrag(p.map { $0.map { NSNumber(value: $0) } }, &e), "\(String(describing: e))") }
  func shot(_ name: String) { try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/\(name).png")) }
  func mark(_ name: String) { FileManager.default.createFile(atPath: "\(out)/mark-\(name)-\(Date().timeIntervalSince1970)", contents: nil) }

  func el(_ prefix: String) -> XCUIElement {
    app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
  }

  func open(_ mode: String, _ name: String, page: String = "page") {
    continueAfterFailure = true
    app.launchEnvironment["MODE"] = mode
    app.launchEnvironment["PAGE"] = page
    app.launchEnvironment["OUT"] = "\(out)/\(name).json"
    app.launch()
    XCTAssertTrue(el("manta-1").waitForExistence(timeout: 40), "page never drew")
    Thread.sleep(forTimeInterval: 1.0)
  }

  func statusBar(_ mode: String) {
    open(mode, "statusbar-\(mode)")
    let top = el("Bots")
    // A cold simulator drops the first touches.
    for _ in 0..<3 where top.isHittable {
      app.webViews.firstMatch.swipeUp(velocity: .fast)
      Thread.sleep(forTimeInterval: 1.5)
    }
    shot("statusbar-\(mode)-scrolled")
    XCTAssertFalse(top.isHittable, "list did not scroll")
    mark("statusbar-\(mode)-tap")
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0)).withOffset(CGVector(dx: 0, dy: 12)).tap()
    Thread.sleep(forTimeInterval: 1.5)
    shot("statusbar-\(mode)-after-tap")
    if mode == "after" { XCTAssertTrue(top.isHittable, "status bar tap did not scroll to top") }
  }
  func test1StatusBarBefore() { statusBar("before") }
  func test2StatusBarAfter() { statusBar("after") }

  func swipe(_ mode: String) {
    open(mode, "swipe-\(mode)")
    el("manta-1").tap()
    XCTAssertTrue(el("Escape").waitForExistence(timeout: 20), "session never pushed")
    Thread.sleep(forTimeInterval: 1.2)
    let y = Double(app.frame.height) * 0.5
    // Halfway, hold, then back: cancels.
    mark("swipe-\(mode)-cancel")
    drag([[3, y, 0], [3, y, 0.1], [140, y, 0.6], [180, y, 1.0], [180, y, 1.4], [60, y, 1.9]])
    Thread.sleep(forTimeInterval: 1.2)
    shot("swipe-\(mode)-after-cancel")
    XCTAssertTrue(el("Escape").exists, "a cancelled swipe went back")
    // Slow past the middle, released still: commits.
    mark("swipe-\(mode)-commit")
    drag([[3, y, 0], [3, y, 0.1], [120, y, 0.7], [250, y, 1.5], [250, y, 1.8]])
    Thread.sleep(forTimeInterval: 1.2)
    shot("swipe-\(mode)-after-commit")
    XCTAssertFalse(el("Escape").exists, "commit did not go back")
    // Push again and flick: commits from a short distance.
    el("manta-1").tap()
    XCTAssertTrue(el("Escape").waitForExistence(timeout: 20))
    Thread.sleep(forTimeInterval: 1.2)
    mark("swipe-\(mode)-flick")
    drag([[3, y, 0], [3, y, 0.1], [110, y, 0.22]])
    Thread.sleep(forTimeInterval: 1.2)
    shot("swipe-\(mode)-after-flick")
    XCTAssertFalse(el("Escape").exists, "flick did not go back")
    // A sideways drag from the middle of the computer page's rows never goes Back.
    el("manta-1").tap()
    XCTAssertTrue(el("Escape").waitForExistence(timeout: 20))
    Thread.sleep(forTimeInterval: 1.2)
    mark("swipe-\(mode)-middle")
    drag([[120, y, 0], [330, y, 0.4]])
    Thread.sleep(forTimeInterval: 1.0)
    XCTAssertTrue(el("Escape").exists, "a drag from the middle went back")
    Thread.sleep(forTimeInterval: 1.0)
  }
  // A sheet holds Back: the swipe doesn't move the screen, and a committed one closes the sheet.
  func sheet(_ mode: String) {
    open(mode, "sheet-\(mode)")
    el("manta-1").tap()
    XCTAssertTrue(el("Escape").waitForExistence(timeout: 20), "session never pushed")
    Thread.sleep(forTimeInterval: 1.2)
    el("More session actions").tap()
    Thread.sleep(forTimeInterval: 1.5)
    shot("sheet-\(mode)-open")
    let y = Double(app.frame.height) * 0.3
    mark("sheet-\(mode)-swipe")
    drag([[3, y, 0], [120, y, 0.5], [250, y, 1.2], [250, y, 1.5]])
    Thread.sleep(forTimeInterval: 1.5)
    shot("sheet-\(mode)-after-swipe")
    XCTAssertTrue(el("Escape").exists, "the swipe left the session instead of closing the sheet")
  }
  func test5SheetAfter() { sheet("after") }

  // Frame timing over repeated flicks and slow drags; page-b differs only in not rendering the screen beneath as shown.
  func flicks(_ page: String) {
    open("after", "flicks-\(page)", page: page)
    let y = Double(app.frame.height) * 0.5
    for i in 0..<4 {
      el("manta-1").tap()
      XCTAssertTrue(el("Escape").waitForExistence(timeout: 20))
      Thread.sleep(forTimeInterval: 1.2)
      drag(i % 2 == 0 ? [[3, y, 0], [3, y, 0.1], [110, y, 0.22]] : [[3, y, 0], [3, y, 0.1], [120, y, 0.6], [250, y, 1.2]])
      Thread.sleep(forTimeInterval: 1.4)
    }
  }
  func test6FlicksFinal() { flicks("page") }
  func test7FlicksNoShownUnder() { flicks("page-b") }

  func test3SwipeBefore() { swipe("before") }
  func test4SwipeAfter() { swipe("after") }
}
