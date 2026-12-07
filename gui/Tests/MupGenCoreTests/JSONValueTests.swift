import XCTest
@testable import MupGenCore

final class JSONValueTests: XCTestCase {
    func testNestedSerialization() {
        let value = JSONValue.object([
            ("a", .int(1)),
            ("b", .array([.string("x"), .bool(true)])),
            ("c", .object([])),
        ])
        XCTAssertEqual(value.serialized(), "{\n  \"a\": 1,\n  \"b\": [\n    \"x\",\n    true\n  ],\n  \"c\": {}\n}\n")
    }

    func testEscapingAndUnicode() {
        let value = JSONValue.object([("text", .string("quote \" backslash \\ newline\n 中文"))])
        let text = value.serialized()
        XCTAssertTrue(text.contains("quote \\\" backslash \\\\ newline\\n 中文"))
        XCTAssertFalse(text.contains("\\u4e2d"))
    }

    func testNilFilteringKeepsOrder() {
        let value = jsonObject([("z", .int(1)), ("dropped", nil), ("a", .string("2"))])
        XCTAssertEqual(value.serialized(), "{\n  \"z\": 1,\n  \"a\": \"2\"\n}\n")
        XCTAssertNil(JSONValue.from(""))
        XCTAssertNotNil(JSONValue.from("x"))
    }
}
