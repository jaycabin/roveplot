import unittest
from pilot import Pilot, Grid, wheels, clock

class Test(unittest.TestCase):
    def setUp(self):
        self.p = Pilot()
        self.b = dict(rev=self.p.rev,goals=[[9,1],[10,3]])

    def start(self):
        self.b.update(self.p.command('preview',self.b))
        self.p.command('start', self.b)

    def test_route(self):
        self.start()
        for _ in range(3000):
            self.p.tick(.04)
            self.p.grid.cell(self.p.pose)
            if not self.p.owner:
                break
        self.assertEqual(self.p.state,'已到达')
        self.assertGreater(max(y for x,y in self.p.trace),5.6)

    def test_timeout(self):
        self.start()
        self.p.deadline = clock()-1
        self.assertRaises(ValueError,self.p.command,'beat',self.b)
        self.assertFalse(self.p.owner)
        self.assertRaises(ValueError,self.p.command,'start',self.b)

    def test_blocked(self):
        for point in ([5.5,1],[-1,2],[999,999]):
            self.b.update(goals=[point])
            self.assertRaises(ValueError,self.p.command,'preview',self.b)

    def test_stop(self):
        self.start()
        self.p.command('stop',{})
        self.assertEqual(self.p.tick(.04),(0,0,0))

    def test_interlock(self):
        self.start()
        self.p.sim=False
        self.assertEqual(self.p.tick(.04),(0,0,0))
        self.assertFalse(self.p.owner)

    def test_wheels(self):
        self.assertEqual(wheels(0,1,0,1,1,1),[-1,1,1,-1])
