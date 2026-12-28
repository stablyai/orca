#import "Bridging.h"
@protocol DZPath
- (id)initForTouchAtPoint:(CGPoint)p offset:(double)o;
- (void)moveToPoint:(CGPoint)p atOffset:(double)o;
- (void)liftUpAtOffset:(double)o;
@end
@protocol DZRecord
- (id)initWithName:(NSString *)n interfaceOrientation:(long long)o;
- (void)addPointerEventPath:(id)p;
- (BOOL)synthesizeWithError:(NSError **)e;
@end
BOOL DZDrag(NSArray<NSArray<NSNumber *> *> *pts, NSError **err) {
  id<DZPath> path = [(id<DZPath>)[NSClassFromString(@"XCPointerEventPath") alloc] initForTouchAtPoint:CGPointMake(pts[0][0].doubleValue, pts[0][1].doubleValue) offset:0];
  double t = 0;
  for (NSUInteger i = 1; i < pts.count; i++) {
    double x0 = pts[i-1][0].doubleValue, y0 = pts[i-1][1].doubleValue, t0 = pts[i-1][2].doubleValue;
    double x1 = pts[i][0].doubleValue, y1 = pts[i][1].doubleValue, t1 = pts[i][2].doubleValue;
    int n = MAX(1, (int)((t1 - t0) * 60));
    for (int k = 1; k <= n; k++) { double f = (double)k / n; t = t0 + (t1 - t0) * f; [path moveToPoint:CGPointMake(x0 + (x1-x0)*f, y0 + (y1-y0)*f) atOffset:t]; }
  }
  [path liftUpAtOffset:t + 0.01];
  id<DZRecord> rec = [(id<DZRecord>)[NSClassFromString(@"XCSynthesizedEventRecord") alloc] initWithName:@"drag" interfaceOrientation:1];
  [rec addPointerEventPath:path];
  return [rec synthesizeWithError:err];
}
